import { useState, type CSSProperties } from 'react';
import type { ImageSide } from '../../contract.ts';
import { fileSize } from '../paths.ts';

type Side = { id: 'old' | 'new'; title: string; image: ImageSide };

/** The versions of a picture, side by side where there is room, and at one scale so that a change in size shows. */
export function Images({ path, sides }: { path: string; sides: Side[] }) {
  const [widths, setWidths] = useState<Record<string, number>>({});
  const widest = Math.max(1, ...sides.map(({ image }) => widths[image.url] ?? 0));
  return (
    <div className="images" data-testid="diff-images">
      {sides.map((side) => (
        // Another picture starts without the size or the failure of the last one.
        <Picture key={`${side.id}:${side.image.url}`} path={path} {...side} widest={widest} onWidth={(width) => setWidths((last) => ({ ...last, [side.image.url]: width }))} />
      ))}
    </div>
  );
}

function Picture({ path, id, title, image, widest, onWidth }: Side & { path: string; widest: number; onWidth: (width: number) => void }) {
  const [size, setSize] = useState<{ width: number; height: number }>();
  const [isBroken, setBroken] = useState(false);
  const style: (CSSProperties & { '--share': number }) | undefined = size && { '--share': size.width / widest, maxWidth: size.width };
  return (
    <figure className="image-side" data-testid={`diff-image-${id}`}>
      <figcaption>
        <strong>{title}</strong>
        <span className="muted">
          {size ? `${size.width} × ${size.height} · ` : ''}
          {fileSize(image.bytes)}
        </span>
      </figcaption>
      {isBroken ? (
        <p className="muted" data-testid={`diff-image-error-${id}`}>
          This picture is damaged or in a format that cannot be shown.
        </p>
      ) : (
        <img
          src={image.url}
          alt={`${path}: ${title}`}
          style={style}
          onLoad={({ currentTarget: { naturalWidth: width, naturalHeight: height } }) => {
            setSize({ width, height });
            onWidth(width);
          }}
          onError={() => setBroken(true)}
        />
      )}
    </figure>
  );
}
