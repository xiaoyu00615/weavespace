import {
  useLayoutEffect, useMemo, useRef, useState,
  type ComponentPropsWithoutRef,
} from 'react';
import { buildLineNumberModel, logicalLineAt } from './line-number-model';
import { measureLineGutter, type GutterMeasurement } from './measure-line-gutter';
import './editor-line-numbers.css';

type Props = Omit<ComponentPropsWithoutRef<'textarea'>, 'value' | 'defaultValue' | 'wrap'> & {
  value: string;
  /** Real native beforeinput (React's synthetic event is not equivalent). */
  onNativeBeforeInput?: (event: InputEvent) => void;
  registerEditor?: (node: HTMLTextAreaElement) => () => void;
};

/** Presentation-only gutter; the native textarea remains the sole edit/accessibility control. */
export function LineNumberTextarea({
  value,
  onChange,
  onNativeBeforeInput,
  registerEditor,
  onScroll,
  onSelect,
  onFocus,
  onBlur,
  onKeyUp,
  onClick,
  onMouseUp,
  ...props
}: Props) {
  const model = useMemo(() => buildLineNumberModel(value), [value]);
  const wrapper = useRef<HTMLDivElement>(null);
  const area = useRef<HTMLTextAreaElement>(null);
  const mirror = useRef<HTMLDivElement>(null);
  const labels = useRef<HTMLDivElement>(null);
  const [geometry, setGeometry] = useState<GutterMeasurement | null>(null);
  const [current, setCurrent] = useState(1);
  const [focused, setFocused] = useState(false);

  useLayoutEffect(() => {
    const node = area.current;
    if (!node || !onNativeBeforeInput) return;
    node.addEventListener('beforeinput', onNativeBeforeInput);
    return () => node.removeEventListener('beforeinput', onNativeBeforeInput);
  }, [onNativeBeforeInput]);

  useLayoutEffect(() => {
    const node = area.current;
    if (node && registerEditor) return registerEditor(node);
  }, [registerEditor]);

  function syncScroll(node: HTMLTextAreaElement) {
    if (labels.current) {
      labels.current.style.transform = 'translateY(' + -node.scrollTop + 'px)';
    }
  }

  function syncCaret(node: HTMLTextAreaElement) {
    if (model.available) setCurrent(logicalLineAt(node.value, node.selectionStart));
  }

  useLayoutEffect(() => {
    const node = area.current;
    const measurement = mirror.current;
    const container = wrapper.current;
    if (!model.available || !node || !measurement || !container) {
      setGeometry(null);
      return;
    }

    let alive = true;
    const update = () => {
      if (!alive) return;
      const next = measureLineGutter(node, measurement);
      setGeometry(previous => {
        if (!next) return null;
        if (
          previous &&
          previous.lineHeight === next.lineHeight &&
          previous.tops.length === next.tops.length &&
          previous.tops.every((top, index) => top === next.tops[index])
        ) {
          return previous;
        }
        return next;
      });
      syncScroll(node);
      syncCaret(node);
    };

    update();
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(update);
    observer?.observe(node);
    observer?.observe(container);
    document.fonts?.addEventListener('loadingdone', update);
    void document.fonts?.ready.then(() => {
      if (alive) update();
    });

    return () => {
      alive = false;
      observer?.disconnect();
      document.fonts?.removeEventListener('loadingdone', update);
    };
  }, [model]);

  useLayoutEffect(() => {
    if (area.current) syncScroll(area.current);
  }, [geometry]);

  const ready =
    model.available &&
    geometry !== null &&
    geometry.tops.length === model.lines.length;

  return (
    <div
      ref={wrapper}
      className="ws-line-editor"
      data-line-numbers={ready ? 'ready' : model.available ? 'measuring' : 'limited'}
    >
      {/* Reserve the gutter for every eligible document before measurement. Hiding
          only labels on failure prevents textarea-width/soft-wrap/ResizeObserver feedback. */}
      {model.available && (
        <div
          className="ws-line-editor__gutter"
          aria-hidden="true"
          style={{ width: 'calc(' + model.digits + 'ch + 18px)' }}
        >
          {ready && geometry && (
          <div ref={labels} className="ws-line-editor__labels">
            {geometry.tops.map((top, index) => (
              <span
                className="ws-line-editor__number"
                key={index}
                data-line={index + 1}
                data-current={focused && current === index + 1 ? 'true' : undefined}
                style={{
                  top,
                  height: geometry.lineHeight,
                  lineHeight: geometry.lineHeight + 'px',
                }}
              >
                {index + 1}
              </span>
            ))}
          </div>
          )}
        </div>
      )}

      <textarea
        {...props}
        ref={area}
        value={value}
        wrap="soft"
        onChange={event => {
          syncCaret(event.currentTarget);
          onChange?.(event);
        }}
        onScroll={event => {
          syncScroll(event.currentTarget);
          onScroll?.(event);
        }}
        onSelect={event => {
          syncCaret(event.currentTarget);
          onSelect?.(event);
        }}
        onFocus={event => {
          setFocused(true);
          syncCaret(event.currentTarget);
          onFocus?.(event);
        }}
        onBlur={event => {
          setFocused(false);
          onBlur?.(event);
        }}
        onKeyUp={event => {
          syncCaret(event.currentTarget);
          onKeyUp?.(event);
        }}
        onClick={event => {
          syncCaret(event.currentTarget);
          onClick?.(event);
        }}
        onMouseUp={event => {
          syncCaret(event.currentTarget);
          onMouseUp?.(event);
        }}
      />

      {model.available && (
        <div ref={mirror} className="ws-line-editor__mirror" aria-hidden="true">
          {model.lines.map((line, index) => (
            <div key={index}>{line || '\u200b'}</div>
          ))}
        </div>
      )}
    </div>
  );
}
