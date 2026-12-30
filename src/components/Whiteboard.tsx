import {
  useRef,
  useState,
  useEffect,
  useCallback,
  forwardRef,
  useImperativeHandle,
  type ReactElement,
  type CSSProperties,
  type MouseEvent,
  type PointerEvent,
  type TouchEvent,
} from 'react';
import {
  appendDrawingCommands,
  expandDrawingCommand,
  type BoardShape,
  type DrawingCommand,
} from '../lib/boardCommands';

type Tool = 'pen' | 'eraser';
type Theme = 'white' | 'sahil' | 'karatahta';

interface StrokePoint {
  x: number;
  y: number;
}

interface Stroke {
  type: Tool;
  color: string;
  lineWidth: number;
  points: StrokePoint[];
}

export interface WhiteboardProps {
  onBackgroundChange?: (theme: Theme) => void;
  onSendImage?: (dataUrl: string) => void | Promise<void>;
  onExportError?: (message: string) => void;
  compact?: boolean;
}

export interface WhiteboardHandle {
  exportPng(): Promise<string>;
  hasUserDrawing(): boolean;
  applyDrawingCommands(commands: DrawingCommand[]): void;
  clearAiDrawings(): void;
  undoAiDrawing(): void;
}

const MAX_EXPORT_DATA_URL_BYTES = 5 * 1024 * 1024;

function drawStrokeOnContext(ctx: CanvasRenderingContext2D, stroke: Stroke): void {
  ctx.save();
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.lineWidth = stroke.lineWidth;
  ctx.strokeStyle = stroke.color;

  if (stroke.type === 'eraser') {
    ctx.globalCompositeOperation = 'destination-out';
    ctx.strokeStyle = 'rgba(0,0,0,1)';
  } else {
    ctx.globalCompositeOperation = 'source-over';
  }

  const pts = stroke.points;
  if (pts.length === 1) {
    ctx.beginPath();
    ctx.arc(pts[0].x, pts[0].y, ctx.lineWidth / 2, 0, Math.PI * 2);
    ctx.fillStyle = stroke.type === 'eraser' ? 'rgba(0,0,0,1)' : stroke.color;
    ctx.fill();
  } else if (pts.length > 1) {
    ctx.beginPath();
    ctx.moveTo(pts[0].x, pts[0].y);
    for (let i = 1; i < pts.length; i++) {
      ctx.lineTo(pts[i].x, pts[i].y);
    }
    ctx.stroke();
  }
  ctx.restore();
}

function drawShape(ctx: CanvasRenderingContext2D, shape: BoardShape): void {
  ctx.save();
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  if (shape.kind === 'erase') {
    ctx.globalCompositeOperation = 'destination-out';
    ctx.fillRect(shape.x, shape.y, shape.w, shape.h);
    ctx.restore();
    return;
  }

  ctx.strokeStyle = shape.color;
  ctx.fillStyle = shape.color;
  if (shape.kind === 'text') {
    ctx.font = `700 ${shape.size}px sans-serif`;
    // Yazının arkasındaki AI çizgilerini sil ki etiket okunsun.
    ctx.globalCompositeOperation = 'destination-out';
    ctx.fillRect(shape.x - 3, shape.y - shape.size * 0.85 - 3, ctx.measureText(shape.text).width + 6, shape.size * 1.1 + 6);
    ctx.globalCompositeOperation = 'source-over';
    ctx.fillText(shape.text, shape.x, shape.y);
  } else if (shape.kind === 'highlight') {
    ctx.globalAlpha = 0.28;
    ctx.fillRect(shape.x, shape.y, shape.w, shape.h);
  } else {
    ctx.lineWidth = shape.lineWidth;
    ctx.beginPath();
    if (shape.kind === 'circle') {
      ctx.arc(shape.x, shape.y, shape.r, 0, Math.PI * 2);
    } else if (!('x1' in shape)) {
      ctx.rect(shape.x, shape.y, shape.w, shape.h);
    } else {
      ctx.moveTo(shape.x1, shape.y1);
      ctx.lineTo(shape.x2, shape.y2);
      if (shape.kind === 'arrow') {
        const angle = Math.atan2(shape.y2 - shape.y1, shape.x2 - shape.x1);
        const head = Math.max(10, shape.lineWidth * 3);
        for (const side of [-1, 1]) {
          ctx.moveTo(shape.x2, shape.y2);
          ctx.lineTo(
            shape.x2 - head * Math.cos(angle + (side * Math.PI) / 6),
            shape.y2 - head * Math.sin(angle + (side * Math.PI) / 6),
          );
        }
      }
    }
    ctx.stroke();
  }
  ctx.restore();
}

// AI katmanı ayrı tuvalde çizilir: AI'nın silme komutu yalnızca kendi çizimlerini
// etkiler, öğrencinin çizgilerine dokunmaz.
function drawAiLayer(
  ctx: CanvasRenderingContext2D,
  commands: DrawingCommand[],
  width: number,
  height: number,
  dark: boolean,
): void {
  if (commands.length === 0) return;
  const layer = document.createElement('canvas');
  layer.width = width;
  layer.height = height;
  const layerContext = layer.getContext('2d');
  if (!layerContext) return;
  for (const command of commands) {
    for (const shape of expandDrawingCommand(command, width, height, dark)) {
      drawShape(layerContext, shape);
    }
  }
  ctx.drawImage(layer, 0, 0);
}

export const Whiteboard = forwardRef<WhiteboardHandle, WhiteboardProps>(
  function Whiteboard(
    { onBackgroundChange, onSendImage, onExportError, compact = false },
    ref,
  ): ReactElement {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const wrapperRef = useRef<HTMLDivElement>(null);
  const [tool, setTool] = useState<Tool>('pen');
  const [color, setColor] = useState('#1e293b');
  const [activeBg, setActiveBg] = useState<Theme>('white');
  const [showSettings, setShowSettings] = useState(false);
  const [strokes, setStrokes] = useState<Stroke[]>([]);
  const [currentStroke, setCurrentStroke] = useState<Stroke | null>(null);
  const [isDrawing, setIsDrawing] = useState(false);
  const [isExporting, setIsExporting] = useState(false);
  const [aiDrawingCommands, setAiDrawingCommands] = useState<DrawingCommand[]>([]);

  const colors = ['#1e293b', '#f59e0b', '#0284c7', '#059669', '#dc2626'];

  const sahilUnlocked = localStorage.getItem('unlocked_sahil') === 'true';
  const karatahtaUnlocked = localStorage.getItem('unlocked_karatahta') === 'true';

  useEffect(() => {
    onBackgroundChange?.(activeBg);
  }, [activeBg, onBackgroundChange]);

  const redraw = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    for (const stroke of strokes) {
      drawStrokeOnContext(ctx, stroke);
    }
    if (currentStroke) {
      drawStrokeOnContext(ctx, currentStroke);
    }
    drawAiLayer(ctx, aiDrawingCommands, canvas.width, canvas.height, activeBg === 'karatahta');
  }, [strokes, currentStroke, aiDrawingCommands, activeBg]);

  const redrawRef = useRef(redraw);
  useEffect(() => {
    redrawRef.current = redraw;
    redraw();
  }, [redraw]);

  const resizeCanvas = useCallback(() => {
    const canvas = canvasRef.current;
    const wrapper = wrapperRef.current || containerRef.current;
    if (!canvas || !wrapper) return;
    const rect = wrapper.getBoundingClientRect();
    const targetWidth = Math.max(300, Math.floor(rect.width || 600));
    const targetHeight = Math.max(compact ? 240 : 340, Math.floor(rect.height || (compact ? 260 : 380)));
    if (canvas.width !== targetWidth || canvas.height !== targetHeight) {
      canvas.width = targetWidth;
      canvas.height = targetHeight;
      redrawRef.current();
    }
  }, [compact]);

  useEffect(() => {
    resizeCanvas();
    window.addEventListener('resize', resizeCanvas);
    return () => window.removeEventListener('resize', resizeCanvas);
  }, [resizeCanvas]);

  const undoLastStroke = useCallback(() => {
    setStrokes((prev) => (prev.length > 0 ? prev.slice(0, -1) : prev));
  }, []);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        undoLastStroke();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [undoLastStroke]);

  const getCanvasPoint = (
    e:
      | PointerEvent<HTMLCanvasElement>
      | MouseEvent<HTMLCanvasElement>
      | TouchEvent<HTMLCanvasElement>
  ): StrokePoint => {
    const canvas = canvasRef.current;
    if (!canvas) return { x: 0, y: 0 };
    const rect = canvas.getBoundingClientRect();
    const clientX = 'touches' in e ? (e.touches[0]?.clientX ?? 0) : e.clientX;
    const clientY = 'touches' in e ? (e.touches[0]?.clientY ?? 0) : e.clientY;
    const scaleX = rect.width > 0 ? canvas.width / rect.width : 1;
    const scaleY = rect.height > 0 ? canvas.height / rect.height : 1;
    return {
      x: (clientX - rect.left) * scaleX,
      y: (clientY - rect.top) * scaleY,
    };
  };

  const startDrawing = (
    e:
      | PointerEvent<HTMLCanvasElement>
      | MouseEvent<HTMLCanvasElement>
      | TouchEvent<HTMLCanvasElement>
  ) => {
    if (isDrawing) return;
    if (!('touches' in e)) {
      e.preventDefault();
    }
    const point = getCanvasPoint(e);
    setIsDrawing(true);
    const newStroke: Stroke = {
      type: tool,
      color: tool === 'eraser' ? 'transparent' : color,
      lineWidth: tool === 'eraser' ? 22 : 2.5,
      points: [point],
    };
    setCurrentStroke(newStroke);
  };

  const continueDrawing = (
    e:
      | PointerEvent<HTMLCanvasElement>
      | MouseEvent<HTMLCanvasElement>
      | TouchEvent<HTMLCanvasElement>
  ) => {
    if (!isDrawing) return;
    if (!('touches' in e)) {
      e.preventDefault();
    }
    const point = getCanvasPoint(e);
    setCurrentStroke((prev) => (prev ? { ...prev, points: [...prev.points, point] } : null));
  };

  const stopDrawing = () => {
    if (!isDrawing || !currentStroke) {
      setIsDrawing(false);
      setCurrentStroke(null);
      return;
    }
    if (currentStroke.points.length > 0) {
      setStrokes((prev) => [...prev, currentStroke]);
    }
    setIsDrawing(false);
    setCurrentStroke(null);
  };

  const clearBoard = () => {
    setStrokes([]);
    setCurrentStroke(null);
    setAiDrawingCommands([]);
  };

  const clearAiDrawings = useCallback(() => {
    setAiDrawingCommands([]);
  }, []);

  const undoAiDrawing = useCallback(() => {
    setAiDrawingCommands((previous) =>
      previous.length > 0 ? previous.slice(0, -1) : previous,
    );
  }, []);

  const applyDrawingCommands = useCallback((commands: DrawingCommand[]) => {
    if (!Array.isArray(commands) || commands.length === 0) return;
    setAiDrawingCommands((previous) => appendDrawingCommands(previous, commands));
  }, []);

  const exportPng = useCallback(async (): Promise<string> => {
    const canvas = canvasRef.current;
    if (!canvas) {
      throw new Error('Tahta tuvali hazır değil.');
    }

    const scale = Math.min(1, 1600 / canvas.width, 1200 / canvas.height);
    const outputWidth = Math.max(1, Math.floor(canvas.width * scale));
    const outputHeight = Math.max(1, Math.floor(canvas.height * scale));
    const outputCanvas = document.createElement('canvas');
    outputCanvas.width = outputWidth;
    outputCanvas.height = outputHeight;
    const outputContext = outputCanvas.getContext('2d');
    if (!outputContext) {
      throw new Error('Tahta görseli oluşturulamadı.');
    }

    // Kara tahtada açık renkli çizimler beyaz zeminde kaybolur.
    outputContext.fillStyle = activeBg === 'karatahta' ? '#1f2937' : '#ffffff';
    outputContext.fillRect(0, 0, outputWidth, outputHeight);
    outputContext.drawImage(canvas, 0, 0, outputWidth, outputHeight);
    const dataUrl = outputCanvas.toDataURL('image/png');
    // Data URL yalnızca ASCII içerir: karakter sayısı bayt sayısına eşittir.
    if (dataUrl.length > MAX_EXPORT_DATA_URL_BYTES) {
      throw new Error('Tahta görseli 5 MB sınırını aştı.');
    }
    return dataUrl;
  }, [activeBg]);

  useImperativeHandle(
    ref,
    () => ({
      exportPng,
      hasUserDrawing: () => strokes.some((stroke) => stroke.type === 'pen'),
      applyDrawingCommands,
      clearAiDrawings,
      undoAiDrawing,
    }),
    [exportPng, strokes, applyDrawingCommands, clearAiDrawings, undoAiDrawing],
  );

  const sendBoardImage = async (): Promise<void> => {
    if (!onSendImage || isExporting) return;
    setIsExporting(true);
    try {
      const dataUrl = await exportPng();
      await onSendImage(dataUrl);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Tahta görseli gönderilemedi.';
      onExportError?.(message);
    } finally {
      setIsExporting(false);
    }
  };

  const selectTheme = (theme: Theme) => {
    if (theme === 'sahil' && !sahilUnlocked) return;
    if (theme === 'karatahta' && !karatahtaUnlocked) return;
    setActiveBg(theme);
    setShowSettings(false);
  };

  useEffect(() => {
    const handleOutsideClick = (e: Event) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setShowSettings(false);
      }
    };
    document.addEventListener('mousedown', handleOutsideClick);
    return () => document.removeEventListener('mousedown', handleOutsideClick);
  }, []);

  const bgStyle: CSSProperties = {
    backgroundColor: activeBg === 'white' ? '#ffffff' : 'transparent',
    backgroundImage:
      activeBg === 'sahil'
        ? "url('/images/sahiltahta.jpg')"
        : activeBg === 'karatahta'
          ? "url('/images/yazitahtasi.jpg')"
          : 'none',
    backgroundSize: 'cover',
    backgroundPosition: 'center',
    backgroundRepeat: 'no-repeat',
    width: '100%',
    flex: 1,
    minHeight: compact ? '250px' : '350px',
  };

  return (
    <div
      ref={containerRef}
      className="whiteboard-container"
      style={{
        position: 'relative',
        width: '100%',
        height: '100%',
        minHeight: compact ? '310px' : '400px',
        display: 'flex',
        flexDirection: 'column',
      }}
    >
      <div
        className="whiteboard-toolbar"
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: '8px',
          padding: '8px 12px',
          background: 'var(--container)',
          borderBottom: '1px solid rgba(0,216,246,0.15)',
          flexWrap: 'wrap',
        }}
      >
        <div className="whiteboard-tools" style={{ display: 'flex', gap: '4px' }}>
          <button
            type="button"
            className={`wb-tool ${tool === 'pen' ? 'active' : ''}`}
            onClick={() => setTool('pen')}
            title="Kalem"
            style={{
              width: '36px',
              height: '36px',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              background: tool === 'pen' ? 'var(--accent)' : 'var(--canvas)',
              border: '1px solid var(--accent)',
              borderRadius: '8px',
              color: tool === 'pen' ? 'var(--canvas)' : 'var(--text)',
              fontSize: '18px',
              cursor: 'pointer',
              transition: 'var(--btn-transition)',
            }}
          >
            ✏️
          </button>
          <button
            type="button"
            className={`wb-tool ${tool === 'eraser' ? 'active' : ''}`}
            onClick={() => setTool('eraser')}
            title="Silgi"
            style={{
              width: '36px',
              height: '36px',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              background: tool === 'eraser' ? 'var(--error)' : 'var(--canvas)',
              border: '1px solid var(--error)',
              borderRadius: '8px',
              color: 'var(--text)',
              fontSize: '18px',
              cursor: 'pointer',
              transition: 'var(--btn-transition)',
            }}
          >
            🧽
          </button>
          <button
            type="button"
            className="wb-tool"
            onClick={undoLastStroke}
            disabled={strokes.length === 0}
            title="Geri Al (Ctrl+Z)"
            style={{
              width: '36px',
              height: '36px',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              background: 'var(--canvas)',
              border: '1px solid var(--muted)',
              borderRadius: '8px',
              color: 'var(--text)',
              fontSize: '14px',
              cursor: strokes.length > 0 ? 'pointer' : 'not-allowed',
              opacity: strokes.length > 0 ? 1 : 0.45,
              transition: 'var(--btn-transition)',
            }}
          >
            ↩️
          </button>
          <button
            type="button"
            className="wb-tool"
            onClick={clearBoard}
            title="Temizle"
            style={{
              width: '36px',
              height: '36px',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              background: 'var(--canvas)',
              border: '1px solid var(--muted)',
              borderRadius: '8px',
              color: 'var(--text)',
              fontSize: '14px',
              cursor: 'pointer',
              transition: 'var(--btn-transition)',
            }}
          >
            🗑️
          </button>
        </div>

        <div
          className="whiteboard-colors"
          style={{
            display: 'flex',
            gap: '4px',
            marginLeft: '8px',
            paddingLeft: '8px',
            borderLeft: '1px solid rgba(0,216,246,0.15)',
          }}
        >
          {colors.map((c) => (
            <button
              key={c}
              type="button"
              className={`wb-color ${color === c ? 'active' : ''}`}
              onClick={() => {
                setColor(c);
                setTool('pen');
              }}
              title={c}
              style={{
                width: '24px',
                height: '24px',
                borderRadius: '50%',
                border: '2px solid transparent',
                background: c,
                cursor: 'pointer',
                transition: 'var(--btn-transition)',
                transform: color === c ? 'scale(1.2)' : 'scale(1)',
                boxShadow: color === c ? '0 0 0 2px var(--accent)' : 'none',
              }}
            />
          ))}
        </div>

        {onSendImage && (
          <>
            {aiDrawingCommands.length > 0 && (
              <>
                <button
                  type="button"
                  onClick={undoAiDrawing}
                  title="AI çizimini geri al"
                  style={{
                    padding: '7px 8px',
                    borderRadius: '8px',
                    border: '1px solid var(--muted)',
                    background: 'var(--canvas)',
                    color: 'var(--text)',
                    fontSize: '12px',
                    cursor: 'pointer',
                  }}
                >
                  AI Geri Al
                </button>
                <button
                  type="button"
                  onClick={clearAiDrawings}
                  title="AI çizimlerini temizle"
                  style={{
                    padding: '7px 8px',
                    borderRadius: '8px',
                    border: '1px solid var(--muted)',
                    background: 'var(--canvas)',
                    color: 'var(--text)',
                    fontSize: '12px',
                    cursor: 'pointer',
                  }}
                >
                  AI Temizle
                </button>
              </>
            )}
            <button
              type="button"
              onClick={() => void sendBoardImage()}
              disabled={isExporting}
              style={{
                marginLeft: 'auto',
                padding: '7px 10px',
                borderRadius: '8px',
                border: '1px solid var(--accent)',
                background: 'var(--accent)',
                color: 'var(--canvas)',
                fontSize: '12px',
                fontWeight: 700,
                cursor: isExporting ? 'not-allowed' : 'pointer',
                opacity: isExporting ? 0.65 : 1,
              }}
            >
              {isExporting ? 'Gönderiliyor…' : 'Tahtayı Gönder'}
            </button>
          </>
        )}

        <div className="whiteboard-settings" style={{ position: 'relative', marginLeft: 'auto' }}>
          <button
            type="button"
            className="wb-settings-btn"
            onClick={(e) => {
              e.stopPropagation();
              setShowSettings(!showSettings);
            }}
            title="Tahta Ayarları"
            style={{
              width: '36px',
              height: '36px',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              background: 'var(--canvas)',
              border: '1px solid var(--muted)',
              borderRadius: '8px',
              color: 'var(--text)',
              fontSize: '18px',
              cursor: 'pointer',
              transition: 'var(--btn-transition)',
            }}
          >
            ⚙️
          </button>

          {showSettings && (
            <div
              className="wb-settings-dropdown"
              style={{
                position: 'absolute',
                top: 'calc(100% + 8px)',
                right: 0,
                minWidth: '180px',
                background: 'var(--container)',
                border: '1px solid var(--muted)',
                borderRadius: '12px',
                boxShadow: '0 10px 30px rgba(0,0,0,0.3)',
                padding: '8px',
                zIndex: 100,
                display: 'flex',
                flexDirection: 'column',
                gap: '4px',
              }}
              role="menu"
            >
              <button
                type="button"
                role="menuitem"
                className={activeBg === 'white' ? 'active' : ''}
                onClick={() => selectTheme('white')}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: '10px',
                  padding: '10px 12px',
                  background: activeBg === 'white' ? 'var(--accent)' : 'transparent',
                  border: 'none',
                  borderRadius: '8px',
                  color: activeBg === 'white' ? 'var(--canvas)' : 'var(--text)',
                  fontSize: '13px',
                  fontWeight: 600,
                  cursor: 'pointer',
                  textAlign: 'left',
                  transition: 'background 0.15s',
                }}
              >
                ⚪ Sade Beyaz Tahta
              </button>
              <button
                type="button"
                role="menuitem"
                className={activeBg === 'sahil' ? 'active' : ''}
                onClick={() => selectTheme('sahil')}
                disabled={!sahilUnlocked}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: '10px',
                  padding: '10px 12px',
                  background: activeBg === 'sahil' ? 'var(--accent)' : 'transparent',
                  border: 'none',
                  borderRadius: '8px',
                  color: !sahilUnlocked
                    ? 'var(--muted)'
                    : activeBg === 'sahil'
                      ? 'var(--canvas)'
                      : 'var(--text)',
                  fontSize: '13px',
                  fontWeight: 600,
                  cursor: sahilUnlocked ? 'pointer' : 'not-allowed',
                  textAlign: 'left',
                  opacity: sahilUnlocked ? 1 : 0.5,
                  transition: 'background 0.15s',
                }}
              >
                {!sahilUnlocked ? '🔒 ' : ''}🏖️ Gerçekçi Sahil
              </button>
              <button
                type="button"
                role="menuitem"
                className={activeBg === 'karatahta' ? 'active' : ''}
                onClick={() => selectTheme('karatahta')}
                disabled={!karatahtaUnlocked}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: '10px',
                  padding: '10px 12px',
                  background: activeBg === 'karatahta' ? 'var(--accent)' : 'transparent',
                  border: 'none',
                  borderRadius: '8px',
                  color: !karatahtaUnlocked
                    ? 'var(--muted)'
                    : activeBg === 'karatahta'
                      ? 'var(--canvas)'
                      : 'var(--text)',
                  fontSize: '13px',
                  fontWeight: 600,
                  cursor: karatahtaUnlocked ? 'pointer' : 'not-allowed',
                  textAlign: 'left',
                  opacity: karatahtaUnlocked ? 1 : 0.5,
                  transition: 'background 0.15s',
                }}
              >
                {!karatahtaUnlocked ? '🔒 ' : ''}🏫 Klasik Kara Tahta
              </button>
            </div>
          )}
        </div>
      </div>

      <div ref={wrapperRef} className="whiteboard-canvas-wrapper" style={bgStyle}>
        <canvas
          ref={canvasRef}
          className="whiteboard-canvas"
          onPointerDown={startDrawing}
          onPointerMove={continueDrawing}
          onPointerUp={stopDrawing}
          onPointerCancel={stopDrawing}
          onMouseDown={startDrawing}
          onMouseMove={continueDrawing}
          onMouseUp={stopDrawing}
          onMouseLeave={stopDrawing}
          onTouchStart={startDrawing}
          onTouchMove={continueDrawing}
          onTouchEnd={stopDrawing}
          onTouchCancel={stopDrawing}
          style={{ width: '100%', height: '100%', display: 'block', touchAction: 'none' }}
        />
      </div>
    </div>
  );
});