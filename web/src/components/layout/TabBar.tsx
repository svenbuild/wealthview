// The bar at the bottom of a phone: signs without names (a screen reader says them), all equally far apart. Its marker glides to the tapped destination; in Liquid Glass it is a drop that a
// finger can also pull along the bar: letting go opens the page under it.
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type PointerEvent } from 'react';
import { Link, useNavigate } from 'react-router';
import { pickedStyle, useLook } from '../look';
import { motionOff } from '../motion';
import { throughGlass } from './glass';
import { Icon, type IconName } from './icons';

export interface Tab {
  name: string;
  path: string;
}

interface TabBarProps {
  tabs: Tab[];
  /** Name of the open destination, null on the setup pages. */
  current: string | null;
  quiet: boolean;
}

/** A finger that moved this far pulls the drop, before that it is a tap. */
const PULL_PX = 9;

export function TabBar({ tabs, current, quiet }: TabBarProps) {
  const bar = useRef<HTMLElement>(null);
  const drop = useRef<HTMLElement>(null);
  const go = useNavigate();
  const look = useLook();
  const glass = pickedStyle.get() === 'glass';
  useEffect(() => {
    if (glass && bar.current) return throughGlass(bar.current);
  }, [glass, look]);

  const open = tabs.findIndex((tab) => tab.name === current);
  // The marker goes at once, the page a moment later.
  const [tapped, setTapped] = useState<{ at: number; from: number } | null>(null);
  if (tapped && tapped.from !== open) setTapped(null);
  const at = tapped?.at ?? open;

  // The marker lies under the destination it is on; between two it is between both.
  const markAt = useCallback((place: number, glide = false) => {
    const box = bar.current;
    const places = box ? [...box.querySelectorAll<HTMLElement>('.app-tab')] : [];
    const from = places[Math.floor(place)];
    const to = places[Math.ceil(place)];
    if (!box || !from || !to) return;
    const share = place - Math.floor(place);
    const between = (a: number, b: number) => a + (b - a) * share;
    const mark = drop.current;
    if (!mark) return;
    const was = { left: mark.offsetLeft, width: mark.offsetWidth };
    const left = between(from.offsetLeft, to.offsetLeft);
    const width = between(from.offsetWidth, to.offsetWidth);
    mark.style.left = `${left}px`;
    mark.style.width = `${width}px`;
    if (!glide || was.width === 0 || motionOff()) return;
    // It stands in its new place at once and is only drawn on its way there: nothing is laid out while it moves.
    const way = was.left + was.width / 2 - (left + width / 2);
    if (Math.abs(way) < 1) return;
    const long = 1 + Math.min(0.55, Math.abs(way) / 420);
    mark.animate(
      [
        { transform: `translateX(${way}px) scale(${was.width / width}, 1)`, easing: 'cubic-bezier(0.35, 0, 0.5, 0.6)' },
        { transform: `translateX(${way * 0.42}px) scale(${long}, 0.88)`, offset: 0.34, easing: 'cubic-bezier(0.2, 0.55, 0.4, 1)' },
        { transform: `translateX(${way * -0.035}px) scale(0.965, 1.035)`, offset: 0.7, easing: 'ease-in-out' },
        { transform: 'none' },
      ],
      { duration: 460 },
    );
  }, []);
  useLayoutEffect(() => {
    if (!glass || at < 0 || !bar.current) return;
    markAt(at, true);
    const sizes = new ResizeObserver(() => markAt(at));
    for (const tab of bar.current.querySelectorAll('.app-tab')) sizes.observe(tab);
    return () => sizes.disconnect();
  }, [glass, look, at, markAt]);

  const pull = useRef<{ x: number; on: boolean; at: number } | null>(null);
  const placeOf = (x: number) => {
    const middles = [...bar.current!.querySelectorAll('.app-tab')].map((tab) => {
      const box = tab.getBoundingClientRect();
      return box.left + box.width / 2;
    });
    const next = middles.findIndex((middle) => middle > x);
    if (next === 0) return 0;
    if (next < 0) return middles.length - 1;
    return next - 1 + (x - middles[next - 1]!) / (middles[next]! - middles[next - 1]!);
  };
  const down = (event: PointerEvent) => {
    if (glass && event.isPrimary && open >= 0) pull.current = { x: event.clientX, on: false, at: open };
  };
  const move = (event: PointerEvent) => {
    const held = pull.current;
    if (!held || !bar.current) return;
    if (!held.on) {
      if (Math.abs(event.clientX - held.x) < PULL_PX) return;
      held.on = true;
      bar.current.setPointerCapture(event.pointerId);
      bar.current.classList.add('pulled');
    }
    held.at = placeOf(event.clientX);
    markAt(held.at);
  };
  const up = (event: PointerEvent) => {
    const held = pull.current;
    pull.current = null;
    if (!held?.on || !bar.current) return;
    const next = event.type === 'pointerup' ? Math.round(held.at) : open;
    bar.current.classList.remove('pulled');
    markAt(next, true);
    if (next === open) return;
    setTapped({ at: next, from: open });
    void go(tabs[next]!.path);
  };

  return (
    <nav
      ref={bar}
      className="app-tabbar"
      aria-label="Main"
      onPointerDown={down}
      onPointerMove={move}
      onPointerUp={up}
      onPointerCancel={up}
    >
      <i
        ref={drop}
        className={at >= 0 && !quiet ? 'tab-drop' : 'tab-drop away'}
        aria-hidden="true"
      />
      {tabs.map((tab, index) => (
        <Link
          key={tab.name}
          to={tab.path}
          draggable={false}
          className={index === at && !quiet ? 'app-tab active' : 'app-tab'}
          aria-current={tab.name === current ? 'page' : undefined}
          onClick={() => setTapped(index === open ? null : { at: index, from: open })}
        >
          <Icon name={tab.name as IconName} size={25} />
          <span className="visually-hidden">{tab.name}</span>
        </Link>
      ))}
    </nav>
  );
}
