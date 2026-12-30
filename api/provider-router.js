import { randomUUID } from 'node:crypto';
import {
  releaseAiBudget,
  reserveAiBudget,
  settleAiBudget,
} from './ai-guard.js';

const PROVIDERS = {
  llmtr: {
    id: 'llmtr',
    model: 'llmtr/qwen3-5-4b',
    keyEnv: 'LLMTR_API_KEY',
    baseUrlEnv: 'LLMTR_BASE_URL',
    defaultBaseUrl: 'https://llmtr.com/v1',
    inputPricePerMillion: 1,
    outputPricePerMillion: 3,
    cachedInputPricePerMillion: 0.25,
    walletLoadingMultiplier: 1.08,
  },
  groq: {
    id: 'groq',
    model: 'openai/gpt-oss-20b',
    keyEnv: 'GROQ_API_KEY',
    baseUrlEnv: 'GROQ_BASE_URL',
    defaultBaseUrl: 'https://api.groq.com/openai/v1',
    inputPricePerMillion: 0.075,
    outputPricePerMillion: 0.3,
    cachedInputPricePerMillion: 0.037,
    walletLoadingMultiplier: 1,
  },
  gemini: {
    id: 'gemini',
    model: 'gemini-3.5-flash-lite',
    keyEnv: 'GEMINI_API_KEY',
    baseUrlEnv: 'GEMINI_BASE_URL',
    defaultBaseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    inputPricePerMillion: 0.3,
    outputPricePerMillion: 2.5,
    cachedInputPricePerMillion: 0.075,
    walletLoadingMultiplier: 1,
    supportsVision: true,
  },
  deepseek: {
    id: 'deepseek',
    model: 'deepseek-flash',
    keyEnv: 'DEEPSEEK_API_KEY',
    baseUrlEnv: 'DEEPSEEK_BASE_URL',
    defaultBaseUrl: 'https://api.deepseek.com',
    // Use peak and cache-miss rates for the monthly budget guard.
    inputPricePerMillion: 0.3,
    outputPricePerMillion: 1.2,
    cachedInputPricePerMillion: 0.006,
    walletLoadingMultiplier: 1,
  },
};

// Vercel fonksiyonu 30 sn'de kesilir (vercel.json maxDuration); tüm zincir bu bütçeye sığmalı.
const CHAIN_BUDGET_MS = 26_000;
const MAX_PROVIDER_TIMEOUT_MS = 12_000;
const MIN_PROVIDER_TIMEOUT_MS = 3_000;

/** İlk sağlayıcıya bol süre verir, sıradaki her yedek için en az 3 sn ayırır. */
export function providerTimeoutMs(remainingMs, providersAfter) {
  const available = remainingMs - providersAfter * MIN_PROVIDER_TIMEOUT_MS;
  return Math.max(MIN_PROVIDER_TIMEOUT_MS, Math.min(MAX_PROVIDER_TIMEOUT_MS, available));
}

// Gemini-first default (the only vision-capable provider): Gemini absorbs most traffic; Groq and DeepSeek remain
// optional fallbacks, with LLMTR as the final resort.
// Override with AI_PROVIDER_ORDER="gemini,groq,deepseek,llmtr" (or any subset/order).
const DEFAULT_PROVIDER_ORDER = ['gemini', 'groq', 'deepseek', 'llmtr'];

function configuredProviderOrder() {
  const raw = process.env.AI_PROVIDER_ORDER;
  if (raw) {
    const ids = raw
      .split(',')
      .map((id) => id.trim())
      .filter((id) => PROVIDERS[id]);
    if (ids.length > 0) return ids;
  }
  return DEFAULT_PROVIDER_ORDER;
}

function getUserMessage(messages) {
  return [...messages].reverse().find((message) => message.role === 'user')?.content || '';
}

export function determineProvider(mode, messages = []) {
  if (mode === 'micro_quiz_gen' || mode === 'feynman_student') return 'llmtr';

  const lastUserMessage = getUserMessage(messages);
  const complexSignals = /adım adım|detaylı|karşılaştır|çok aşamalı|çok adımlı|kanıtla|ispatla|neden ve nasıl/i;
  if (lastUserMessage.length > 280 || complexSignals.test(lastUserMessage)) return 'llmtr';

  if (mode === 'socratic_tutor' && messages.filter((message) => message.role !== 'system').length > 4) {
    return 'llmtr';
  }

  return 'gemini';
}

function getProviderKey(provider, apiKeyOverride) {
  if (provider.id === 'deepseek' && apiKeyOverride) return apiKeyOverride;
  return process.env[provider.keyEnv];
}

function getProviderBaseUrl(provider) {
  return (process.env[provider.baseUrlEnv] || provider.defaultBaseUrl).replace(/\/+$/, '');
}

function getProviderRequestUrl(provider) {
  const baseUrl = getProviderBaseUrl(provider);
  if (/\/chat\/completions$/.test(baseUrl)) return baseUrl;
  return `${baseUrl}/chat/completions`;
}

function sanitizeProviderLog(value) {
  return String(value || '')
    .replace(/AIza[A-Za-z0-9_-]+/g, '[REDACTED_GEMINI_KEY]')
    .replace(/AQ\.[A-Za-z0-9_-]+/g, '[REDACTED_GEMINI_KEY]')
    .replace(/(authorization["']?\s*[:=]\s*["']?Bearer\s+)[^\s"',}]+/gi, '$1[REDACTED]')
    .replace(/([?&](?:key|api_key)=)[^&#\s]+/gi, '$1[REDACTED]');
}

function getProviderModel(provider) {
  if (provider.id === 'gemini') {
    return process.env.GEMINI_MODEL?.trim() || provider.model;
  }
  return provider.model;
}

function providerChainFor(apiKeyOverride) {
  return configuredProviderOrder()
    .map((id) => PROVIDERS[id])
    .filter((provider) => Boolean(getProviderKey(provider, apiKeyOverride)));
}

function getUsage(data) {
  const usage = data?.usage || {};
  const inputTokens = Number(usage.prompt_tokens ?? usage.input_tokens);
  const outputTokens = Number(usage.completion_tokens ?? usage.output_tokens);
  const cachedTokens = Number(
    usage.prompt_tokens_details?.cached_tokens ?? usage.input_tokens_details?.cached_tokens ?? 0,
  );

  return {
    inputTokens: Number.isFinite(inputTokens) && inputTokens > 0 ? inputTokens : null,
    outputTokens: Number.isFinite(outputTokens) && outputTokens > 0 ? outputTokens : null,
    cachedTokens: Number.isFinite(cachedTokens) && cachedTokens >= 0 ? cachedTokens : 0,
  };
}

function conservativePromptTokenBound(systemPrompt, messages, imageDataUrl) {
  const requestMessages = [{ role: 'system', content: systemPrompt }, ...messages];
  const imageTokens = imageDataUrl ? 258 : 0;
  // UTF-8 bytes are a conservative proxy for text tokens; add framing overhead.
  return (
    Buffer.byteLength(JSON.stringify(requestMessages), 'utf8') +
    requestMessages.length * 16 +
    imageTokens
  );
}

function costFor(provider, inputTokens, outputTokens, cachedTokens = 0) {
  const discountedInputTokens = Math.min(inputTokens, cachedTokens);
  const fullPriceTokens = Math.max(0, inputTokens - discountedInputTokens);
  const inputCost =
    (fullPriceTokens * provider.inputPricePerMillion +
      discountedInputTokens * provider.cachedInputPricePerMillion) /
    1_000_000;
  const outputCost = (outputTokens * provider.outputPricePerMillion) / 1_000_000;

  return (inputCost + outputCost) * provider.walletLoadingMultiplier;
}

function estimatedAttemptCost(provider, inputTokenBound, maxTokens) {
  return costFor(provider, inputTokenBound, maxTokens);
}

function normalizeApiError(provider, status, bodyText) {
  const error = new Error(`${provider.id} returned HTTP ${status}.`);
  error.provider = provider.id;
  error.retryable = [401, 403, 404, 408, 409, 429].includes(status) || status >= 500;
  error.mayHaveBilled = status >= 500;
  error.code = status === 429 ? 'PROVIDER_RATE_LIMITED' : 'PROVIDER_ERROR';
  error.providerDetail = bodyText.slice(0, 300);
  return error;
}

async function callProvider(provider, {
  systemPrompt,
  messages,
  maxTokens,
  temperature,
  apiKeyOverride,
  imageDataUrl,
  timeoutMs,
}) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  const url = getProviderRequestUrl(provider);
  const model = getProviderModel(provider);
  const requestMessages = [...messages];
  if (imageDataUrl) {
    const lastUserIndex = requestMessages.findLastIndex((message) => message.role === 'user');
    if (lastUserIndex >= 0) {
      const lastUserMessage = requestMessages[lastUserIndex];
      const text =
        typeof lastUserMessage.content === 'string' ? lastUserMessage.content : '';
      // Görsel yalnızca görsel destekleyen sağlayıcıya gider; yedek sağlayıcılar
      // metinle devam eder ve tahtayı görmediklerini bilir.
      requestMessages[lastUserIndex] = {
        ...lastUserMessage,
        content: provider.supportsVision
          ? [
              { type: 'text', text },
              { type: 'image_url', image_url: { url: imageDataUrl } },
            ]
          : `${text}\n[Not: Öğrencinin tahta görseli iletilemedi; tahtayı gördüğünü iddia etme.]`,
      };
    }
  }
  const requestBody = {
    model,
    messages: [{ role: 'system', content: systemPrompt }, ...requestMessages],
    temperature,
    stream: false,
  };

  if (provider.id === 'groq') {
    requestBody.max_completion_tokens = maxTokens;
    requestBody.reasoning_effort = 'low';
    requestBody.include_reasoning = false;
  } else {
    requestBody.max_tokens = maxTokens;
  }
  if (provider.id === 'llmtr') requestBody.reasoning = false;

  let response;
  try {
    response = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${getProviderKey(provider, apiKeyOverride)}`,
      },
      body: JSON.stringify(requestBody),
      signal: controller.signal,
    });
  } catch (fetchError) {
    const error = new Error(`${provider.id} request failed.`);
    error.provider = provider.id;
    error.retryable = true;
    error.mayHaveBilled = true;
    error.code = fetchError?.name === 'AbortError' ? 'PROVIDER_TIMEOUT' : 'PROVIDER_NETWORK_ERROR';
    throw error;
  } finally {
    clearTimeout(timeout);
  }

  if (!response.ok) {
    const bodyText = await response.text().catch(() => '');
    if (process.env.NODE_ENV !== 'production') {
      console.error('[ai-provider]', JSON.stringify({
        provider: provider.id,
        targetUrl: sanitizeProviderLog(url),
        model: sanitizeProviderLog(model),
        status: response.status,
        apiDetail: sanitizeProviderLog(bodyText).slice(0, 1000),
      }));
    }
    throw normalizeApiError(provider, response.status, bodyText);
  }

  let data;
  try {
    data = await response.json();
  } catch {
    const error = new Error(`${provider.id} returned an invalid response.`);
    error.provider = provider.id;
    error.retryable = true;
    error.mayHaveBilled = true;
    error.code = 'PROVIDER_INVALID_RESPONSE';
    throw error;
  }

  const rawContent = data?.choices?.[0]?.message?.content;
  const content = typeof rawContent === 'string' ? rawContent.trim() : '';
  if (!content) {
    const error = new Error(`${provider.id} returned empty content.`);
    error.provider = provider.id;
    error.retryable = true;
    error.mayHaveBilled = true;
    error.code = 'EMPTY_HINT';
    throw error;
  }

  return { content, usage: getUsage(data) };
}

function fallbackEstimatedTokens(
  responseContent,
  systemPrompt,
  messages,
  maxTokens,
  imageDataUrl,
) {
  const promptTokens = conservativePromptTokenBound(systemPrompt, messages, imageDataUrl);
  const outputTokenBound = Math.min(
    maxTokens,
    Buffer.byteLength(responseContent || '', 'utf8') + 16,
  );
  return { inputTokens: promptTokens, outputTokens: outputTokenBound, cachedTokens: 0 };
}

export async function callRoutedModel({
  mode,
  topicId,
  systemPrompt,
  messages,
  maxTokens = 180,
  temperature = 0.5,
  userId = null,
  apiKeyOverride,
  imageDataUrl,
}) {
  const chain = providerChainFor(apiKeyOverride);
  if (chain.length === 0) {
    const error = new Error('No AI provider API key is configured.');
    error.code = 'NO_API_KEY';
    throw error;
  }

  const reservationId = randomUUID();
  const inputTokenBound = conservativePromptTokenBound(systemPrompt, messages, imageDataUrl);
  const reserveCostUsd = chain.reduce(
    (total, provider) => total + estimatedAttemptCost(provider, inputTokenBound, maxTokens),
    0,
  );

  const budgetReserved = await reserveAiBudget({
    reservationId,
    userId,
    reservedCostUsd: reserveCostUsd,
  });
  if (!budgetReserved) {
    const error = new Error('The monthly AI budget has been reached.');
    error.code = 'AI_BUDGET_EXCEEDED';
    throw error;
  }

  let incurredCostUsd = 0;
  let totalInputTokens = 0;
  let totalOutputTokens = 0;
  const attemptedProviders = [];
  let finalError;
  let successfulContent = null;
  let successfulProvider = null;

  const deadline = Date.now() + CHAIN_BUDGET_MS;
  for (const [index, provider] of chain.entries()) {
    attemptedProviders.push(provider);
    try {
      const result = await callProvider(provider, {
        systemPrompt,
        messages,
        maxTokens,
        temperature,
        apiKeyOverride,
        imageDataUrl,
        timeoutMs: providerTimeoutMs(deadline - Date.now(), chain.length - index - 1),
      });
      const fallbackUsage = fallbackEstimatedTokens(
        result.content,
        systemPrompt,
        messages,
        maxTokens,
        imageDataUrl,
      );
      const inputTokens = result.usage.inputTokens ?? fallbackUsage.inputTokens;
      const outputTokens = result.usage.outputTokens ?? fallbackUsage.outputTokens;
      incurredCostUsd += costFor(provider, inputTokens, outputTokens, result.usage.cachedTokens);
      totalInputTokens += inputTokens;
      totalOutputTokens += outputTokens;
      successfulContent = result.content;
      successfulProvider = provider;
      break;
    } catch (error) {
      finalError = error;
      if (error?.mayHaveBilled) {
        incurredCostUsd += estimatedAttemptCost(provider, inputTokenBound, maxTokens);
        totalInputTokens += inputTokenBound;
        totalOutputTokens += maxTokens;
      }

      if (!error?.retryable || attemptedProviders.length >= chain.length) break;
    }
  }

  if (successfulContent !== null && successfulProvider) {
    try {
      await settleAiBudget({
        reservationId,
        mode,
        topicId,
        provider: attemptedProviders.map((item) => item.id).join('->'),
        model: getProviderModel(successfulProvider),
        inputTokens: totalInputTokens,
        outputTokens: totalOutputTokens,
        costUsd: incurredCostUsd,
      });
    } catch {
      // The still-reserved worst-case amount keeps the cap safe; return the paid answer.
    }
    return successfulContent;
  }

  if (incurredCostUsd > 0) {
    await settleAiBudget({
      reservationId,
      mode,
      topicId,
      provider: attemptedProviders.map((item) => item.id).join('->'),
      model: attemptedProviders.at(-1)
        ? getProviderModel(attemptedProviders.at(-1))
        : 'unknown',
      inputTokens: totalInputTokens,
      outputTokens: totalOutputTokens,
      costUsd: incurredCostUsd,
    });
  } else {
    await releaseAiBudget(reservationId);
  }

  finalError ||= new Error('All configured AI providers failed.');
  finalError.code ||= 'PROVIDER_ERROR';
  throw finalError;
}
