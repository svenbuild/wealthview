// Settings: how the app looks on this device. Small pictures to tap, each drawn in the colors it stands for; what is tapped
// shows at once on the whole app. The sliders of the glass are there only while it is picked.
import { useEffect, useRef, useState, type PointerEvent } from 'react';
import {
  ACCENTS,
  DEFAULT_GLASS,
  GLASS_PARTS,
  pick,
  pickedAccent,
  pickedColor,
  pickedStyle,
  setGlass,
  STYLES,
  useGlass,
  type Color,
  type Glass,
  type Style,
} from '../../components/look';
import { throughGlass } from '../../components/layout/glass';
import { Info } from '../../components/Info';
import { Slider } from '../../components/Slider';
import { SettingsGroup } from './Groups';

const COLOR_NAMES: Record<Color, string> = { light: 'Light', dark: 'Dark', black: 'Pure black', system: 'System' };
const STYLE_NAMES: Record<Style, string> = { plain: 'Classic', material: 'Material You', glass: 'Liquid Glass' };
const COLOR_ORDER = ['light', 'dark', 'black', 'system'] as const satisfies readonly Color[];
const PART_NAMES: Record<keyof Glass, string> = { refraction: 'Refraction', blur: 'Blur', clear: 'Transparency', shine: 'Shine' };
const PERCENT = Array.from({ length: 21 }, (_, index) => index * 5);

export function LookSection() {
  const color = pickedColor.use();
  const style = pickedStyle.use();
  const accent = pickedAccent.use();
  const shownColor = color === 'system' ? 'dark' : color;
  return (
    <SettingsGroup title="Appearance">
      <div className="look-part" role="group" aria-label="Color">
        <h3>Color</h3>
        <div className="look-row four">
          {COLOR_ORDER.map((option) => (
            <button key={option} type="button" className="look-pick" aria-pressed={option === color} onClick={() => pick(pickedColor, option)}>
              {option === 'system' ? (
                <span className="look-halves">
                  <Mini color="light" style={style} accent={accent} />
                  <Mini color="dark" style={style} accent={accent} />
                </span>
              ) : (
                <Mini color={option} style={style} accent={accent} />
              )}
              <span>{COLOR_NAMES[option]}</span>
            </button>
          ))}
        </div>
      </div>
      <div className="look-part" role="group" aria-label="Style">
        <h3>Style</h3>
        <div className="look-row three">
          {STYLES.map((option) => (
            <button
              key={option}
              type="button"
              className="look-pick"
              aria-pressed={option === style}
              onClick={() => void (option === 'plain' ? Promise.resolve() : import('../../styles/looks.css')).then(() => pick(pickedStyle, option))}
            >
              <Mini color={shownColor} style={option} accent={accent} />
              <span>{STYLE_NAMES[option]}</span>
            </button>
          ))}
        </div>
      </div>
      <div className="look-part" role="group" aria-label="Accent color">
        <h3>Accent color</h3>
        <div className="look-dots">
          {ACCENTS.map((option) => (
            <button key={option} type="button" data-accent={option} data-color={shownColor} aria-pressed={option === accent} aria-label={option} title={option} onClick={() => pick(pickedAccent, option)}>
              <i />
            </button>
          ))}
        </div>
      </div>
      {style === 'glass' ? <GlassSliders /> : null}
    </SettingsGroup>
  );
}

/** A tiny phone with a number, a line, two rows and the bar. */
function Mini({ color, style, accent }: { color: string; style: Style; accent: string }) {
  return (
    <span className="look-mini" data-color={color} data-style={style} data-accent={accent} aria-hidden="true">
      <b />
      <svg viewBox="0 0 60 22" preserveAspectRatio="none">
        <polyline points="0,19 9,15 17,17 26,9 35,12 45,5 52,7 60,2" />
      </svg>
      <em>
        <i />
        <i />
      </em>
      <u>
        <i />
        <i />
        <i />
      </u>
    </span>
  );
}

function GlassSliders() {
  const glass = useGlass();
  const all = Math.round((glass.refraction + glass.blur + glass.clear + glass.shine) / 20) * 5;
  const changed = GLASS_PARTS.some((part) => glass[part] !== DEFAULT_GLASS[part]);
  return (
    <div className="look-part look-glass" role="group" aria-label="Glass">
      <h3>
        Glass
        <Info>Drag the piece of glass to see what it does. Hard to read? Less transparency or more blur helps.</Info>
        <button type="button" className="quiet" disabled={!changed} onClick={() => setGlass(DEFAULT_GLASS)}>
          Reset
        </button>
      </h3>
      <GlassTry />
      <SliderRow label="Strength" value={all} main onChange={(value) => setGlass({ refraction: value, blur: value, clear: value, shine: value })} />
      {GLASS_PARTS.map((part) => (
        <SliderRow key={part} label={PART_NAMES[part]} value={glass[part]} onChange={(value) => setGlass({ [part]: value })} />
      ))}
    </div>
  );
}

function SliderRow({ label, value, main, onChange }: { label: string; value: number; main?: boolean; onChange(value: number): void }) {
  return (
    <div className={main ? 'look-slide main' : 'look-slide'}>
      <span>{label}</span>
      <Slider label={label} stops={PERCENT} value={value} unit="%" onChange={onChange} />
      <small className="num">{value}</small>
    </div>
  );
}

/** A piece of glass over made-up numbers, to move around. */
function GlassTry() {
  const pane = useRef<HTMLSpanElement>(null);
  const grab = useRef<{ x: number; y: number } | null>(null);
  const [at, setAt] = useState({ x: 0, y: 0 });
  useEffect(() => (pane.current ? throughGlass(pane.current) : undefined), []);
  const down = (event: PointerEvent) => {
    grab.current = { x: event.clientX - at.x, y: event.clientY - at.y };
    pane.current!.setPointerCapture(event.pointerId);
  };
  const move = (event: PointerEvent) => {
    const box = pane.current?.parentElement;
    if (!grab.current || !box || !pane.current) return;
    const most = { x: (box.clientWidth - pane.current.offsetWidth) / 2, y: (box.clientHeight - pane.current.offsetHeight) / 2 };
    setAt({
      x: Math.max(-most.x, Math.min(most.x, event.clientX - grab.current.x)),
      y: Math.max(-most.y, Math.min(most.y, event.clientY - grab.current.y)),
    });
  };
  const up = () => (grab.current = null);
  return (
    <div className="glass-try" aria-hidden="true">
      <div className="glass-scene">
        <i />
        <i />
        <i />
        <i />
        <b>48&apos;250</b>
        <span>Bitcoin, Ether, funds</span>
      </div>
      <span ref={pane} className="glass-piece" style={{ translate: `${at.x}px ${at.y}px` }} onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} />
    </div>
  );
}
