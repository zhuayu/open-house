import { useId } from 'react';
import { Icon } from './Icon';

interface Props {
  heading: string;
  description: string;
  actionLabel: string;
  onCreate: () => void;
}

// Replay the roof, walls and doorway on hover. The three strokes share the
// outline used for the empty community and project illustrations.
function BlankMark() {
  const gradientId = useId();
  return (
    <svg
      className="entry-blank__mark"
      viewBox="-15 -15 94 94"
      width="168"
      height="168"
      fill="none"
      aria-hidden
    >
      <defs>
        <linearGradient
          id={gradientId}
          gradientUnits="userSpaceOnUse"
          x1="6"
          y1="58"
          x2="58"
          y2="6"
        >
          <stop offset="0" stopColor="#01220b" />
          <stop offset="0.5" stopColor="#016a21" />
          <stop offset="1" stopColor="#00b238" />
        </linearGradient>
      </defs>
      <g
        stroke={`url(#${gradientId})`}
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <path className="entry-blank__mark-line" pathLength={1}
          d="M6 29Q6 25 9.2 22.6L27.8 7.6Q32 4.2 36.2 7.6L54.8 22.6Q58 25 58 29" />
        <path className="entry-blank__mark-line" pathLength={1}
          d="M58 29V49Q58 58 49 58H42M22 58H15Q6 58 6 49V29" />
        <path className="entry-blank__mark-line" pathLength={1}
          d="M42 58V39C42 32 37.5 28 32 28S22 32 22 39V58" />
      </g>
    </svg>
  );
}

export function EntryBlankState({
  heading,
  description,
  actionLabel,
  onCreate,
}: Props) {
  return (
    <div className="entry-section">
      <header className="entry-section__head">
        <h1 className="entry-section__title">{heading}</h1>
      </header>
      <div className="entry-blank">
        <BlankMark />
        <p className="entry-blank__desc">{description}</p>
        <button type="button" className="entry-blank__cta" onClick={onCreate}>
          <Icon name="plus" size={15} /> {actionLabel}
        </button>
      </div>
    </div>
  );
}
