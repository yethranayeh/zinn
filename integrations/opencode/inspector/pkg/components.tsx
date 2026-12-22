/** @jsxImportSource @opentui/solid */

import type { CurrentMark } from "./options.ts";
import type { DisplayRow } from "./rows.ts";
import type { Ctx } from "./types.ts";
import type { RGBA } from "@opentui/core";
import type { JSX } from "@opentui/solid";

import { For, Show, createMemo, createSignal } from "solid-js";

import { CONTEXT_SEPARATOR, LABEL_SEPARATOR, labelColors } from "./data.ts";
import { CLAIM_GLYPH, RAIL_COLUMNS, SESSION_GLYPH } from "./options.ts";
import {
  CHIP_PAD,
  columnTone,
  isRestingColumn,
  taskPriorityCell,
  taskPriorityMeta,
} from "./presentation.ts";
import { isDoneColumn, truncate } from "./rows.ts";
import {
  TINT_ALPHA_STRONG,
  TINT_ALPHA_SUBTLE,
  columnToneColor,
  inspectorTheme,
  toneColor,
} from "./theme.ts";

export function Overflow(props: {
  ctx: Ctx;
  count: number;
  label: string;
  onOpen: () => void;
}): JSX.Element {
  const theme = () => inspectorTheme(props.ctx);
  const [hover, setHover] = createSignal(false);
  const onClick = (event: { stopPropagation: () => void }) => {
    event.stopPropagation();

    if (hover()) {
      props.onOpen();
    }
  };

  return (
    <box
      flexDirection="row"
      gap={1}
      backgroundColor={hover() ? theme().backgroundElement : "transparent"}
      onMouseOver={() => setHover(true)}
      onMouseOut={() => setHover(false)}
      onMouseUp={onClick}
    >
      <text width={RAIL_COLUMNS} flexShrink={0} fg={theme().borderSubtle}>
        │
      </text>
      <text flexShrink={0} fg={theme().textMuted}>{`+${props.count} ${props.label}`}</text>
    </box>
  );
}

export function RailLine(props: {
  ctx: Ctx;
  glyph: string;
  color?: RGBA;
  onMouseDown?: () => void;
  children: JSX.Element;
}): JSX.Element {
  const theme = () => inspectorTheme(props.ctx);

  return (
    <box flexDirection="row" gap={1} onMouseDown={props.onMouseDown}>
      <text width={RAIL_COLUMNS} flexShrink={0} fg={props.color ?? theme().borderSubtle}>
        {props.glyph}
      </text>
      {props.children}
    </box>
  );
}

type MetaPart = {
  text: string;
  color: string | RGBA | null;
  chip: boolean;
  sep: boolean;
};

export function Row(props: {
  ctx: Ctx;
  row: DisplayRow;
  titleColumns: number;
  metaColumns: number;
  dense: boolean;
  current: CurrentMark;
  markGlyph?: string;
  onOpen: () => void;
}): JSX.Element {
  const theme = () => inspectorTheme(props.ctx);
  const keyColor = toneColor(props.ctx, () => props.row.tone);
  const metaColor = () => theme().textMuted;
  const glyph = () => props.current === "glyph";
  const done = () => isDoneColumn(props.row.column, props.row.category);
  const mark = () => {
    if (glyph()) {
      if (props.markGlyph !== undefined) {
        return props.markGlyph;
      }

      if (props.row.holder !== null) {
        return CLAIM_GLYPH[props.row.holder];
      }

      if (props.row.mine) {
        return SESSION_GLYPH;
      }
    }

    if (props.row.created) {
      return "+";
    }

    if (done()) {
      return "│";
    }

    if (!props.dense && !isRestingColumn(props.row.column, props.row.category)) {
      return props.row.glyph || "│";
    }

    return "│";
  };
  const markColor = () => {
    if (glyph()) {
      if (props.markGlyph !== undefined) {
        return theme().accent;
      }

      if (props.row.holder === "mine") {
        return theme().accent;
      }

      if (props.row.holder === "theirs") {
        return theme().warning;
      }

      if (props.row.mine) {
        return theme().accent;
      }
    }

    if (props.row.created) {
      return theme().info;
    }

    if (props.row.unknown) {
      return theme().warning;
    }

    if (done()) {
      return theme().success;
    }

    if (!props.dense && props.row.glyph.length > 0) {
      return keyColor();
    }

    return theme().borderSubtle;
  };
  const createdBadge = () => !props.dense && props.row.created && mark() !== "+";
  const railColor = () => (done() ? theme().success : theme().borderSubtle);
  const metaMark = () => (props.row.created && mark() !== "+" ? "+" : "│");
  const metaMarkColor = () => (props.row.created && mark() !== "+" ? theme().info : railColor());
  const [hover, setHover] = createSignal(false);
  const onEnter = () => setHover(true);
  const onLeave = () => setHover(false);
  const wash = (color: RGBA) => {
    const [r, g, b] = color.toInts();
    const byte = (n: number) => n.toString(16).padStart(2, "0");
    return `#${byte(r)}${byte(g)}${byte(b)}${hover() ? TINT_ALPHA_STRONG : TINT_ALPHA_SUBTLE}`;
  };
  const background = () => {
    if (done()) {
      return wash(theme().success);
    }
    return hover() ? theme().backgroundElement : "transparent";
  };
  const onClick = (event: { stopPropagation: () => void }) => {
    event.stopPropagation();
    if (hover()) {
      props.onOpen();
    }
  };

  const head = (
    <box flexDirection="row" gap={1}>
      <text width={RAIL_COLUMNS} flexShrink={0} fg={markColor()}>
        {mark()}
      </text>

      <text flexShrink={0} fg={keyColor()}>
        {props.row.key}
        <Show when={createdBadge()}>
          <span style={{ fg: theme().info }}>+</span>
        </Show>
      </text>
      {!props.dense && (
        <text flexShrink={0} fg={metaColor()}>
          {taskPriorityCell(props.row.priority, { full: false }).text}
        </text>
      )}

      <text wrapMode="none" flexShrink={1} fg={metaColor()}>
        {truncate(props.row.title, props.titleColumns - (createdBadge() ? 1 : 0))}
      </text>
    </box>
  );

  const metaPlan = createMemo<Array<MetaPart>>(() => {
    const budget = props.metaColumns;
    const parts: Array<MetaPart> = [];
    const contexts: Array<MetaPart> = [];
    if (props.row.column.length > 0) {
      contexts.push({
        text: props.row.column,
        color: columnToneColor(theme(), columnTone(props.row.category)),
        chip: false,
        sep: false,
      });
    }
    const priority = taskPriorityMeta(props.row.priority);
    if (priority !== null) {
      contexts.push({
        text: priority.text,
        color: priority.color,
        chip: priority.chip,
        sep: false,
      });
    }

    let used = contexts.reduce(
      (sum, part) => sum + part.text.length + (part.chip ? CHIP_PAD : 0),
      0,
    );
    used += Math.max(0, contexts.length - 1) * CONTEXT_SEPARATOR.length;
    contexts.forEach((part, index) => {
      if (index > 0) {
        parts.push({ text: CONTEXT_SEPARATOR, color: null, chip: false, sep: true });
      }
      parts.push(part);
    });

    let shown = 0;
    for (let i = 0; i < props.row.labels.length; i++) {
      const label = props.row.labels[i]!;
      let separator = "";
      if (shown > 0) {
        separator = LABEL_SEPARATOR;
      } else if (contexts.length > 0) {
        separator = CONTEXT_SEPARATOR;
      }
      const leftovers = props.row.labels.length - i - 1;
      const reserve = leftovers > 0 ? 2 + String(leftovers).length : 0;
      if (used + separator.length + label.length + reserve > budget) {
        break;
      }
      if (separator.length > 0) {
        parts.push({ text: separator, color: null, chip: false, sep: true });
      }
      parts.push({ text: label, color: labelColors().get(label) ?? null, chip: false, sep: false });
      used += separator.length + label.length;
      shown++;
    }

    const hidden = props.row.labels.length - shown;
    if (hidden > 0) {
      const tail = ` +${hidden}`;
      if (used + tail.length <= budget) {
        parts.push({ text: tail, color: null, chip: false, sep: false });
      }
    }
    return parts;
  });

  const meta = () => (
    <box flexDirection="row" gap={1}>
      <text width={RAIL_COLUMNS} flexShrink={0} fg={metaMarkColor()}>
        {metaMark()}
      </text>
      <text wrapMode="none" flexShrink={1} fg={metaColor()}>
        <For each={metaPlan()}>
          {(part) => (
            <Show
              when={!part.chip}
              fallback={
                <>
                  <span style={{ fg: metaColor() }}> </span>
                  <span style={{ fg: part.color, bg: `${part.color}${TINT_ALPHA_STRONG}` }}>
                    {part.text}
                  </span>
                  <span style={{ fg: metaColor() }}> </span>
                </>
              }
            >
              <span style={{ fg: part.sep ? theme().borderSubtle : (part.color ?? metaColor()) }}>
                {part.text}
              </span>
            </Show>
          )}
        </For>
      </text>
    </box>
  );

  return (
    <box
      flexDirection={props.dense ? "column" : "row"}
      backgroundColor={background()}
      onMouseOver={onEnter}
      onMouseOut={onLeave}
      onMouseUp={onClick}
    >
      {head}
      <Show when={props.dense}>{meta()}</Show>
    </box>
  );
}
