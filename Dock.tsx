import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { GripVertical } from 'lucide-react';

const positionKey = 'spoke.toolbar.v1';
type Position = { x: number; y: number };

function savedPosition(): Position | null {
  try {
    const point = JSON.parse(localStorage.getItem(positionKey) ?? 'null');
    if (Number.isFinite(point?.x) && Number.isFinite(point?.y)) return point;
  } catch {}
  return null;
}

export function Dock({ children }: { children: ReactNode }) {
  const host = useRef<HTMLDivElement>(null);
  const drag = useRef<{ x: number; y: number } | null>(null);
  const [preferred, setPreferred] = useState(savedPosition);
  const [position, setPosition] = useState<Position | null>(null);
  const reset = () => {
    setPreferred(null);
    try { localStorage.removeItem(positionKey); } catch {}
  };
  const move = (left: number, top: number) => {
    setPreferred({ x: left, y: top });
  };
  useLayoutEffect(() => {
    const el = host.current!;
    const stage = el.closest('.app')!.querySelector('.stage')!;
    if (!preferred) {
      setPosition(null);
      return;
    }
    const clamp = () => {
      const area = stage.getBoundingClientRect();
      const x = Math.max(area.left + 8, Math.min(preferred.x, area.right - el.offsetWidth - 8));
      const y = Math.max(72, Math.min(preferred.y, area.bottom - el.offsetHeight - 8));
      setPosition({ x, y });
    };
    clamp();
    const observer = new ResizeObserver(clamp);
    observer.observe(stage);
    observer.observe(el);
    const timer = window.setTimeout(() => {
      try { localStorage.setItem(positionKey, JSON.stringify(preferred)); } catch {}
    }, 180);
    return () => { observer.disconnect(); clearTimeout(timer); };
  }, [preferred]);
  const below = position && position.y < window.innerHeight / 2;
  return <div ref={host} className={`drawing-dock${below ? ' dock-high' : ''}`}
    style={position ? { left: position.x, top: position.y, bottom: 'auto', transform: 'none' } : undefined}>
    <button type="button" className="dock-grip" aria-label="Move toolbar" title="Drag to move. Double-click to reset."
      onPointerDown={e => {
        const rect = host.current!.getBoundingClientRect();
        drag.current = { x: e.clientX - rect.left, y: e.clientY - rect.top };
        e.currentTarget.setPointerCapture(e.pointerId);
      }}
      onPointerMove={e => {
        if (drag.current) move(e.clientX - drag.current.x, e.clientY - drag.current.y);
      }}
      onLostPointerCapture={() => { drag.current = null; }}
      onDoubleClick={reset}
      onKeyDown={e => {
        if (e.key === 'Enter' || e.key === 'Home') reset();
        if (!e.key.startsWith('Arrow')) return;
        e.preventDefault();
        e.stopPropagation();
        const { top, left } = host.current!.getBoundingClientRect();
        move(left + (e.key === 'ArrowLeft' ? -24 : e.key === 'ArrowRight' ? 24 : 0),
          top + (e.key === 'ArrowUp' ? -24 : e.key === 'ArrowDown' ? 24 : 0));
      }}><GripVertical size={16}/></button>
    {children}
  </div>;
}
