import {
  Axes,
  Circle,
  FadeIn,
  FunctionPlot,
  LaTeX,
  Line,
  Player,
  Sequence,
  Text,
  Vector,
  Write,
  type PlayerRef,
} from '@elucim/core';
import { useEffect, useMemo, useRef, useState } from 'react';

import { fmt, makePlot, toSvg } from '../lib/plot';
import { ACCENT, AXIS_STYLE, SCENE_BACKGROUND, SCENE_TEXT } from '../lib/theme';
import type { TutorialMeta, TutorialProps } from '../lib/tutorial';
import { useVizShareState } from '../lib/viz-share';

export const tutorial: TutorialMeta = {
  id: 'linear-equation-two-vars',
  title: 'Two unknowns: 2x + 3y = 12',
  blurb: 'A Feynman-style take: from "6 fruits, 12 coins" to a line made of paired solutions.',
  kind: 'elucim',
  order: 25,
};

const DURATION = 420;
const COINS = 12;

const PLOT = makePlot({ domain: [-1, 9], range: [-1, 7], scale: 56, padX: 56, padY: 92 });

interface Pair {
  x: number;
  y: number;
}

/** Every whole-number (x, y) with ax + by = c, both non-negative. */
function wholeNumberPairs(a: number, b: number, c: number): Pair[] {
  const pairs: Pair[] = [];
  if (a <= 0 || b <= 0) return pairs;
  for (let x = 0; x <= Math.floor(c / a) + 1; x += 1) {
    const rest = c - a * x;
    if (rest < 0) break;
    const y = rest / b;
    if (Math.abs(y - Math.round(y)) < 1e-9) pairs.push({ x, y });
  }
  return pairs;
}

/** Clamps a submitted number to the interactive control range. */
function seededNumber(value: unknown, fallback: number, min: number, max: number): number {
  return typeof value === 'number' && Number.isFinite(value)
    ? Math.min(max, Math.max(min, value))
    : fallback;
}

export default function LinearEquationTwoVars({ initial }: TutorialProps = {}) {
  const [a, setA] = useState(() => seededNumber(initial?.params.a, 2, 1, 5));
  const [b, setB] = useState(() => seededNumber(initial?.params.b, 3, 0.25, 5));
  const playerRef = useRef<PlayerRef | null>(null);

  useVizShareState('linear-equation-two-vars', { a, b });

  // Preview mode pauses the submitted frame; coefficients are already seeded.
  useEffect(() => {
    if (initial?.frame === undefined) return;
    playerRef.current?.pause();
    playerRef.current?.seekToFrame(initial.frame);
  }, [initial]);

  const fn = useMemo(() => (x: number) => (COINS - a * x) / b, [a, b]);
  const pairs = useMemo(() => wholeNumberPairs(a, b, COINS), [a, b]);
  const xIntercept = COINS / a;
  const yIntercept = COINS / b;
  const slope = -a / b;

  return (
    <div className="stage">
      <div className="player-shell">
        <Player
          ref={playerRef}
          width={PLOT.width}
          height={PLOT.height}
          fps={30}
          durationInFrames={DURATION}
          loop
          background={SCENE_BACKGROUND}
          controlsBackground={SCENE_TEXT.controls}
          controlsColor={SCENE_TEXT.text}
          controlsAccent={ACCENT.purple}
          style={{ width: '100%', maxWidth: `${PLOT.width}px` }}
        >
          <Scene a={a} b={b} fn={fn} pairs={pairs} xIntercept={xIntercept} yIntercept={yIntercept} />
        </Player>
      </div>

      <aside className="panel">
        <h3>Change the problem</h3>
        <Coefficient
          id="eq-a"
          label="a — price of each x"
          value={a}
          min={1}
          max={5}
          step={0.25}
          onChange={setA}
        />
        <Coefficient
          id="eq-b"
          label="b — price of each y"
          value={b}
          min={1}
          max={5}
          step={0.25}
          onChange={setB}
        />
        <p className="control-note control-note-lead">
          The 12 coins are fixed. Watch what the two knobs do to the graph:
          <strong>a</strong> tilts the line, and <strong>b</strong> decides how many fewer y you get for each extra x.
        </p>
        <p className="control-note control-note-lead">
          The equation doesn't force a single answer — it lays out every pair at once.
        </p>

        <h3>What the line is saying</h3>
        <dl className="readout readout-spaced">
          <dt>Equation</dt>
          <dd>
            {fmt(a)}x + {fmt(b)}y = {COINS}
          </dd>
          <dt>x-intercept (all x, no y)</dt>
          <dd>({fmt(xIntercept, 2)}, 0)</dd>
          <dt>y-intercept (all y, no x)</dt>
          <dd>(0, {fmt(yIntercept, 2)})</dd>
          <dt>Slope (for each extra x, how much less y)</dt>
          <dd>{fmt(slope)}</dd>
          <dt>Whole-number solutions</dt>
          <dd>{pairs.length === 0 ? 'None in this range' : pairs.map((p) => `(${fmt(p.x)}, ${fmt(p.y)})`).join(', ')}</dd>
        </dl>
        <p className="control-note control-note-lead">
          The slope is this exchange: with the coin total fixed, each extra x costs {fmt(a / b)} y.
        </p>
        <p className="control-note control-note-lead">So the line always falls as it moves right.</p>
      </aside>
    </div>
  );
}

function Coefficient({
  id,
  label,
  value,
  min,
  max,
  step,
  onChange,
}: {
  id: string;
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  onChange: (value: number) => void;
}) {
  return (
    <div className="control">
      <div className="control-head">
        <label htmlFor={id}>{label}</label>
        <span className="value">{fmt(value)}</span>
      </div>
      <input
        id={id}
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(event) => onChange(Number(event.target.value))}
      />
    </div>
  );
}

function Scene({
  a,
  b,
  fn,
  pairs,
  xIntercept,
  yIntercept,
}: {
  a: number;
  b: number;
  fn: (x: number) => number;
  pairs: Pair[];
  xIntercept: number;
  yIntercept: number;
}) {
  const topLine = PLOT.origin[1] - PLOT.range[1] * PLOT.scale;

  return (
    <>
      <Axes
        domain={PLOT.domain}
        range={PLOT.range}
        origin={PLOT.origin}
        scale={PLOT.scale}
        showGrid
        tickStep={1}
        {...AXIS_STYLE}
      />

      {/* Beat 1 — the childlike question, before any algebra. */}
      <Sequence from={0} durationInFrames={110}>
        <Text x={PLOT.width / 2} y={topLine + 22} fill={SCENE_TEXT.text} fontSize={16} textAnchor="middle">
          Bought 6 fruits: some cost 2 coins each, some cost 3 each.
        </Text>
        <Sequence from={40}>
          <Write duration={40}>
            <Text x={PLOT.width / 2} y={topLine + 48} fill={ACCENT.orange} fontSize={16} textAnchor="middle">
              Paid 12 coins in total. How many of each kind?
            </Text>
          </Write>
        </Sequence>
      </Sequence>

      {/* Beat 2 — name the unknowns; the equation is a relationship. */}
      <Sequence from={110} durationInFrames={90}>
        <Write duration={35}>
          <Text x={PLOT.width / 2} y={topLine + 22} fill={SCENE_TEXT.muted} fontSize={15} textAnchor="middle">
            Call the count of 2-coin fruits x, and the 3-coin fruits y.
          </Text>
        </Write>
        <Sequence from={30}>
          <FadeIn duration={25}>
            <LaTeX
              expression={`${fmt(a)}x + ${fmt(b)}y = ${COINS}`}
              x={PLOT.width / 2}
              y={topLine + 56}
              color={ACCENT.purple}
              fontSize={22}
            />
          </FadeIn>
        </Sequence>
      </Sequence>

      {/* Beat 3 — one pair, checked by hand. */}
      <Sequence from={200} durationInFrames={110}>
        <Write duration={35}>
          <Text x={PLOT.width / 2} y={topLine + 22} fill={SCENE_TEXT.muted} fontSize={15} textAnchor="middle">
            Try one combination first: 3 of the first kind, 2 of the second.
          </Text>
        </Write>
        <Sequence from={28}>
          <FadeIn duration={25}>
            <LaTeX
              expression={`${fmt(a)}\\cdot 3 + ${fmt(b)}\\cdot 2 = ${fmt(a * 3 + b * 2)}${
                Math.abs(a * 3 + b * 2 - COINS) < 1e-9 ? '\\ \\checkmark' : '\\ \\neq ' + COINS
              }`}
              x={PLOT.width / 2}
              y={topLine + 56}
              color={ACCENT.green}
              fontSize={19}
            />
          </FadeIn>
        </Sequence>
      </Sequence>

      {/* Beat 4 — every solution is a pair; plotting them draws a line. */}
      <Sequence from={310}>
        <Write duration={35}>
          <Text x={PLOT.width / 2} y={topLine + 22} fill={SCENE_TEXT.muted} fontSize={15} textAnchor="middle">
            Every pair that adds up to 12 coins is a solution — plot them all and they line up.
          </Text>
        </Write>
      </Sequence>

      {/* The line itself, revealed with the last beat. */}
      <Sequence from={300}>
        <FadeIn duration={40}>
          <FunctionPlot
            fn={fn}
            domain={PLOT.domain}
            yClamp={PLOT.range}
            origin={PLOT.origin}
            scale={PLOT.scale}
            color={ACCENT.purple}
            strokeWidth={2.75}
          />
        </FadeIn>
      </Sequence>

      {/* Intercepts: the two “all of one kind” answers. */}
      <Sequence from={330}>
        <FadeIn duration={30}>
          <Circle
            cx={toSvg(PLOT, xIntercept, 0)[0]}
            cy={toSvg(PLOT, xIntercept, 0)[1]}
            r={5}
            fill={ACCENT.orange}
            stroke={SCENE_TEXT.surface}
            strokeWidth={2}
          />
          <LaTeX
            expression={`(${fmt(xIntercept, 2)},\\,0)`}
            x={toSvg(PLOT, xIntercept, 0)[0]}
            y={toSvg(PLOT, xIntercept, 0)[1] + (xIntercept > 6 ? 30 : 26)}
            color={ACCENT.orange}
            fontSize={13}
          />
          <Circle
            cx={toSvg(PLOT, 0, yIntercept)[0]}
            cy={toSvg(PLOT, 0, yIntercept)[1]}
            r={5}
            fill={ACCENT.orange}
            stroke={SCENE_TEXT.surface}
            strokeWidth={2}
          />
          <LaTeX
            expression={`(0,\\,${fmt(yIntercept, 2)})`}
            x={toSvg(PLOT, 0, yIntercept)[0] + 34}
            y={toSvg(PLOT, 0, yIntercept)[1] - 8}
            color={ACCENT.orange}
            fontSize={13}
            align="left"
          />
        </FadeIn>
      </Sequence>

      {/* Whole-number pairings within the story's window. */}
      <Sequence from={350}>
        {pairs.map((pair, index) => (
          <Sequence key={`pair-${index}`} from={index * 8}>
            <FadeIn duration={20}>
              <Circle
                cx={toSvg(PLOT, pair.x, pair.y)[0]}
                cy={toSvg(PLOT, pair.x, pair.y)[1]}
                r={6}
                fill={ACCENT.green}
                stroke={SCENE_TEXT.surface}
                strokeWidth={2}
              />
              <LaTeX
                expression={`(${fmt(pair.x)},\\,${fmt(pair.y)})`}
                x={toSvg(PLOT, pair.x, pair.y)[0] + 10}
                y={toSvg(PLOT, pair.x, pair.y)[1] - 10}
                color={ACCENT.green}
                fontSize={12}
                align="left"
              />
            </FadeIn>
          </Sequence>
        ))}
      </Sequence>

      {/* Slope, drawn as a step: +1 in x costs a/b in y. */}
      <Sequence from={380}>
        <FadeIn duration={25}>
          <Vector
            from={[1, (COINS - a * 1) / b]}
            to={[2, (COINS - a * 2) / b]}
            origin={PLOT.origin}
            scale={PLOT.scale}
            color={ACCENT.green}
            strokeWidth={1.5}
          />
          <Line
            x1={toSvg(PLOT, 1, (COINS - a * 1) / b)[0]}
            y1={toSvg(PLOT, 1, (COINS - a * 1) / b)[1]}
            x2={toSvg(PLOT, 2, (COINS - a * 1) / b)[0]}
            y2={toSvg(PLOT, 2, (COINS - a * 1) / b)[1]}
            stroke={ACCENT.green}
            strokeWidth={1}
            lineStyle="dashed"
            opacity={0.6}
          />
        </FadeIn>
      </Sequence>
    </>
  );
}
