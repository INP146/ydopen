import { css } from '@codemirror/lang-css';
import { html } from '@codemirror/lang-html';
import { javascript } from '@codemirror/lang-javascript';
import { json } from '@codemirror/lang-json';
import { markdown } from '@codemirror/lang-markdown';
import { python } from '@codemirror/lang-python';
import { rust } from '@codemirror/lang-rust';
import { xml } from '@codemirror/lang-xml';
import { yaml } from '@codemirror/lang-yaml';
import {
  HighlightStyle,
  StreamLanguage,
  syntaxHighlighting,
} from '@codemirror/language';
import { properties } from '@codemirror/legacy-modes/mode/properties';
import { shell } from '@codemirror/legacy-modes/mode/shell';
import { toml } from '@codemirror/legacy-modes/mode/toml';
import { Compartment, EditorState, type Extension } from '@codemirror/state';
import { EditorView, keymap } from '@codemirror/view';
import { tags as t } from '@lezer/highlight';
import { basicSetup } from 'codemirror';
import { useEffect, useRef, useState } from 'react';

function resolveLanguageExtension(filePath: string): Extension[] {
  const lower = filePath.slice(filePath.lastIndexOf('/') + 1).toLowerCase();
  const dot = lower.lastIndexOf('.');
  const ext = dot > 0 && dot < lower.length - 1 ? lower.slice(dot + 1) : '';

  if (ext === 'json' || ext === 'jsonc') return [json()];
  if (ext === 'js' || ext === 'mjs' || ext === 'cjs' || ext === 'jsx') {
    return [javascript({ jsx: true })];
  }
  if (ext === 'ts' || ext === 'tsx') {
    return [javascript({ typescript: true, jsx: true })];
  }
  if (ext === 'md' || ext === 'markdown') return [markdown()];
  if (ext === 'html' || ext === 'htm') return [html()];
  if (ext === 'css') return [css()];
  if (ext === 'xml') return [xml()];
  if (ext === 'py') return [python()];
  if (ext === 'rs') return [rust()];
  if (ext === 'yaml' || ext === 'yml') return [yaml()];
  if (ext === 'toml') return [StreamLanguage.define(toml)];
  if (
    ext === 'sh' ||
    ext === 'bash' ||
    ext === 'zsh' ||
    ext === 'rc' ||
    lower === 'profile'
  ) {
    return [StreamLanguage.define(shell)];
  }
  if (
    ext === 'conf' ||
    ext === 'cfg' ||
    ext === 'ini' ||
    ext === 'env' ||
    ext === 'properties' ||
    ext === 'service' ||
    lower === 'ydopen-release' ||
    lower === 'os-release' ||
    lower === 'wpa_supplicant.conf' ||
    lower === 'sshd_config'
  ) {
    return [StreamLanguage.define(properties)];
  }
  return [];
}

const darkHighlightStyle = HighlightStyle.define([
  { tag: [t.keyword, t.modifier, t.operatorKeyword], color: '#c084fc' },
  { tag: [t.string, t.special(t.string), t.regexp], color: '#86efac' },
  { tag: [t.number, t.bool, t.null, t.atom], color: '#fdba74' },
  { tag: [t.propertyName, t.attributeName], color: '#7dd3fc' },
  { tag: [t.function(t.variableName), t.definition(t.variableName)], color: '#93c5fd' },
  { tag: [t.typeName, t.className, t.tagName], color: '#fcd34d' },
  { tag: [t.comment, t.lineComment, t.blockComment], color: '#71717a', fontStyle: 'italic' },
  { tag: [t.punctuation, t.bracket, t.separator], color: '#a1a1aa' },
  { tag: [t.operator], color: '#d4d4d8' },
  { tag: [t.heading], color: '#fafafa', fontWeight: '600' },
  { tag: [t.link, t.url], color: '#38bdf8', textDecoration: 'underline' },
]);

const lightHighlightStyle = HighlightStyle.define([
  { tag: [t.keyword, t.modifier, t.operatorKeyword], color: '#7c3aed' },
  { tag: [t.string, t.special(t.string), t.regexp], color: '#15803d' },
  { tag: [t.number, t.bool, t.null, t.atom], color: '#c2410c' },
  { tag: [t.propertyName, t.attributeName], color: '#0369a1' },
  { tag: [t.function(t.variableName), t.definition(t.variableName)], color: '#1d4ed8' },
  { tag: [t.typeName, t.className, t.tagName], color: '#b45309' },
  { tag: [t.comment, t.lineComment, t.blockComment], color: '#71717a', fontStyle: 'italic' },
  { tag: [t.punctuation, t.bracket, t.separator], color: '#52525b' },
  { tag: [t.operator], color: '#27272a' },
  { tag: [t.heading], color: '#09090b', fontWeight: '600' },
  { tag: [t.link, t.url], color: '#0284c7', textDecoration: 'underline' },
]);

function buildThemeExtension(isDark: boolean): Extension[] {
  const editorTheme = EditorView.theme(
    {
      '&': {
        height: '100%',
        fontSize: '12px',
        backgroundColor: isDark ? '#0c0c0e' : '#ffffff',
        color: isDark ? '#e4e4e7' : '#18181b',
      },
      '.cm-scroller': {
        fontFamily: 'var(--font-mono)',
        lineHeight: '1.6',
        overflow: 'auto',
      },
      '.cm-content': {
        padding: '12px 0',
        caretColor: isDark ? '#fafafa' : '#18181b',
      },
      '.cm-line': {
        padding: '0 14px 0 10px',
      },
      '.cm-gutters': {
        backgroundColor: isDark ? '#0c0c0e' : '#fafafa',
        color: isDark ? '#52525b' : '#a1a1aa',
        borderRight: isDark ? '1px solid #232329' : '1px solid #e4e4e7',
        minWidth: '40px',
        userSelect: 'none',
      },
      '.cm-activeLineGutter': {
        backgroundColor: isDark ? '#18181b' : '#f4f4f5',
        color: isDark ? '#a1a1aa' : '#52525b',
      },
      '.cm-activeLine': {
        backgroundColor: isDark ? 'rgba(255, 255, 255, 0.03)' : 'rgba(24, 24, 27, 0.03)',
      },
      '.cm-selectionBackground, ::selection': {
        backgroundColor: isDark ? 'rgba(56, 189, 248, 0.22)' : 'rgba(14, 165, 233, 0.18)',
      },
      '&.cm-focused .cm-selectionBackground': {
        backgroundColor: isDark ? 'rgba(56, 189, 248, 0.28)' : 'rgba(14, 165, 233, 0.22)',
      },
      '.cm-cursor': {
        borderLeftColor: isDark ? '#fafafa' : '#18181b',
      },
      '.cm-panels': {
        backgroundColor: isDark ? '#111113' : '#fafafa',
        color: isDark ? '#e4e4e7' : '#18181b',
        borderColor: isDark ? '#232329' : '#e4e4e7',
      },
      '.cm-textfield': {
        backgroundColor: isDark ? '#18181b' : '#ffffff',
        borderColor: isDark ? '#27272a' : '#d4d4d8',
        borderRadius: '4px',
      },
      '.cm-button': {
        backgroundImage: 'none',
        backgroundColor: isDark ? '#1f1f23' : '#f4f4f5',
        borderColor: isDark ? '#27272a' : '#d4d4d8',
        borderRadius: '4px',
      },
      '&.cm-focused': {
        outline: 'none',
      },
    },
    { dark: isDark },
  );

  return [
    editorTheme,
    syntaxHighlighting(isDark ? darkHighlightStyle : lightHighlightStyle),
  ];
}

function useIsDarkTheme(): boolean {
  const [isDark, setIsDark] = useState<boolean>(() =>
    document.documentElement.classList.contains('dark'),
  );

  useEffect(() => {
    const root = document.documentElement;
    const observer = new MutationObserver(() => {
      setIsDark(root.classList.contains('dark'));
    });
    observer.observe(root, { attributes: true, attributeFilter: ['class'] });
    return () => observer.disconnect();
  }, []);

  return isDark;
}

/** 基于 CodeMirror 6 的轻量代码编辑器（自动按文件名高亮、支持行号 / ⌘F 搜索 / 亮暗主题） */
export function CodeEditor({
  filePath,
  value,
  readOnly,
  onChange,
  onSaveShortcut,
}: {
  filePath: string;
  value: string;
  readOnly: boolean;
  onChange: (next: string) => void;
  onSaveShortcut?: () => void;
}) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const viewRef = useRef<EditorView | null>(null);
  const themeCompartmentRef = useRef(new Compartment());
  const readOnlyCompartmentRef = useRef(new Compartment());
  const languageCompartmentRef = useRef(new Compartment());
  const onChangeRef = useRef(onChange);
  const onSaveRef = useRef(onSaveShortcut);
  const isDark = useIsDarkTheme();

  onChangeRef.current = onChange;
  onSaveRef.current = onSaveShortcut;

  useEffect(() => {
    const parent = containerRef.current;
    if (!parent) return;

    const saveKeymap = keymap.of([
      {
        key: 'Mod-s',
        run: () => {
          onSaveRef.current?.();
          return true;
        },
      },
    ]);

    const state = EditorState.create({
      doc: value,
      extensions: [
        basicSetup,
        saveKeymap,
        languageCompartmentRef.current.of(resolveLanguageExtension(filePath)),
        themeCompartmentRef.current.of(buildThemeExtension(isDark)),
        readOnlyCompartmentRef.current.of([
          EditorState.readOnly.of(readOnly),
          EditorView.editable.of(!readOnly),
        ]),
        EditorView.updateListener.of((update) => {
          if (update.docChanged) {
            onChangeRef.current(update.state.doc.toString());
          }
        }),
      ],
    });

    const view = new EditorView({ state, parent });
    viewRef.current = view;
    return () => {
      view.destroy();
      viewRef.current = null;
    };
    // 仅在切换打开的文件路径时重建编辑器实例
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filePath]);

  // 同步外部 value（如点击“还原”）
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const current = view.state.doc.toString();
    if (current !== value) {
      view.dispatch({
        changes: { from: 0, to: current.length, insert: value },
      });
    }
  }, [value]);

  // 同步亮/暗主题
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({
      effects: themeCompartmentRef.current.reconfigure(buildThemeExtension(isDark)),
    });
  }, [isDark]);

  // 同步只读态
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({
      effects: readOnlyCompartmentRef.current.reconfigure([
        EditorState.readOnly.of(readOnly),
        EditorView.editable.of(!readOnly),
      ]),
    });
  }, [readOnly]);

  return (
    <div
      ref={containerRef}
      className="min-h-0 flex-1 overflow-hidden rounded-lg border border-border/80"
    />
  );
}
