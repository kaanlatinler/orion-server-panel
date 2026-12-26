'use client';
import { useMemo, useRef, useState } from 'react';

/** Satır numaralı düz metin düzenleyici. Ctrl/Cmd+S `onSave` çağırır, Tab girinti ekler. */
export function CodeArea({ value, onChange, onSave, readOnly }: { value: string; onChange?: (v: string) => void; onSave?: () => void; readOnly?: boolean }) {
  const [cursor, setCursor] = useState({ line: 1, col: 1 });
  const ref = useRef<HTMLTextAreaElement>(null);
  const gutter = useRef<HTMLPreElement>(null);
  const lines = useMemo(() => value.split('\n').length, [value]);
  const numbers = useMemo(() => Array.from({ length: lines }, (_, i) => i + 1).join('\n'), [lines]);

  const onKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
      e.preventDefault();
      onSave?.();
    } else if (e.key === 'Tab' && !e.shiftKey && !readOnly) {
      e.preventDefault();
      const el = e.currentTarget;
      const { selectionStart: s, selectionEnd: en } = el;
      onChange?.(value.slice(0, s) + '  ' + value.slice(en));
      requestAnimationFrame(() => el.setSelectionRange(s + 2, s + 2));
    }
  };
  const updateCursor = () => {
    const el = ref.current;
    if (!el) return;
    const before = el.value.slice(0, el.selectionStart);
    setCursor({ line: before.split('\n').length, col: el.selectionStart - before.lastIndexOf('\n') });
  };

  return (
    <div className="flex h-full flex-col">
      <div className="flex min-h-0 flex-1 overflow-hidden bg-surface-2">
        <pre ref={gutter} aria-hidden className="select-none overflow-hidden border-r px-2 py-3 text-right font-mono text-xs leading-5 text-muted-foreground/70">
          {numbers}
        </pre>
        <textarea
          ref={ref}
          value={value}
          readOnly={readOnly}
          onChange={(e) => onChange?.(e.target.value)}
          onKeyDown={onKeyDown}
          onKeyUp={updateCursor}
          onClick={updateCursor}
          onScroll={(e) => gutter.current && (gutter.current.scrollTop = e.currentTarget.scrollTop)}
          spellCheck={false}
          autoCapitalize="off"
          autoCorrect="off"
          wrap="off"
          aria-label="Dosya içeriği"
          className="h-full flex-1 resize-none bg-transparent px-3 py-3 font-mono text-xs leading-5 outline-none"
        />
      </div>
      <div className="flex justify-between border-t px-4 py-1.5 text-[11px] text-muted-foreground">
        <span>
          Satır {cursor.line}, Sütun {cursor.col}
        </span>
        <span>
          {lines} satır · UTF-8 · {value.includes('\r\n') ? 'CRLF' : 'LF'}
        </span>
      </div>
    </div>
  );
}
