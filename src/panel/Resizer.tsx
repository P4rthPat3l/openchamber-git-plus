import { useRef } from 'react';

const KEY_STEP = 16;

/**
 * The edge between two parts. On the `x` axis it sizes the part before it, and on the `y` axis the part
 * after it. Drag it, use the arrow keys, or double-click for the default size.
 */
export function Resizer(props: {
  testId: string;
  label: string;
  axis: 'x' | 'y';
  onDrag: (size: number) => void;
  onResize: (size: number | null) => void;
}) {
  const { axis } = props;
  const edge = useRef<HTMLDivElement>(null);
  const hasDragged = useRef(false);
  // The part as drawn, which the style sheet keeps within its limits.
  const part = () => (axis === 'x' ? edge.current?.previousElementSibling : edge.current?.nextElementSibling)?.getBoundingClientRect() ?? new DOMRect();
  const size = () => Math.round(axis === 'x' ? part().width : part().height);

  return (
    <div
      ref={edge}
      className="resizer"
      role="separator"
      aria-orientation={axis === 'x' ? 'vertical' : 'horizontal'}
      aria-label={props.label}
      tabIndex={0}
      data-axis={axis}
      data-testid={props.testId}
      onPointerDown={(event) => {
        if (event.button !== 0) return;
        event.preventDefault();
        event.currentTarget.setPointerCapture(event.pointerId);
      }}
      onPointerMove={(event) => {
        if (!event.currentTarget.hasPointerCapture(event.pointerId)) return;
        hasDragged.current = true;
        props.onDrag(axis === 'x' ? event.clientX - part().left : part().bottom - event.clientY);
      }}
      onLostPointerCapture={() => {
        // A click without a drag keeps the default size.
        if (!hasDragged.current) return;
        hasDragged.current = false;
        props.onResize(size());
      }}
      onDoubleClick={() => props.onResize(null)}
      onKeyDown={(event) => {
        const [smaller, larger] = axis === 'x' ? ['ArrowLeft', 'ArrowRight'] : ['ArrowDown', 'ArrowUp'];
        const step = event.key === smaller ? -KEY_STEP : event.key === larger ? KEY_STEP : 0;
        if (!step) return;
        event.preventDefault();
        props.onResize(size() + step);
      }}
    />
  );
}
