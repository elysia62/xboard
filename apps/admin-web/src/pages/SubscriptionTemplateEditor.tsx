import { useEffect, useRef } from "react";
import * as monaco from "monaco-editor/esm/vs/editor/editor.api.js";
import "monaco-editor/esm/vs/basic-languages/yaml/yaml.contribution.js";
import "monaco-editor/esm/vs/basic-languages/ini/ini.contribution.js";
import EditorWorker from "monaco-editor/esm/vs/editor/editor.worker.js?worker";
import JsonWorker from "monaco-editor/esm/vs/language/json/json.worker.js?worker";
import "monaco-editor/esm/vs/language/json/monaco.contribution.js";
import type { TemplateSourceSyntax } from "@xboard/contracts";

self.MonacoEnvironment = {
  getWorker: (_module: string, label: string) =>
    label === "json" ? new JsonWorker() : new EditorWorker(),
};

export default function SubscriptionTemplateEditor({
  value,
  syntax,
  label,
  onChange,
}: {
  value: string;
  syntax: TemplateSourceSyntax;
  label: string;
  onChange: (value: string) => void;
}) {
  const container = useRef<HTMLDivElement>(null);
  const editor = useRef<monaco.editor.IStandaloneCodeEditor | null>(null);
  const latest = useRef({ value, onChange });
  latest.current = { value, onChange };
  useEffect(() => {
    if (!container.current) return;
    const getTheme = () =>
      document.documentElement.classList.contains("dark") ||
      document.documentElement.dataset.theme === "dark"
        ? "vs-dark"
        : "vs";
    const model = monaco.editor.createModel(latest.current.value, syntax);
    const instance = monaco.editor.create(container.current, {
      model,
      theme: getTheme(),
      ariaLabel: label,
      fontSize: 14,
      automaticLayout: true,
      minimap: { enabled: false },
      wordWrap: "on",
      scrollBeyondLastLine: false,
      occurrencesHighlight: "off",
      // A textarea remains available to keyboard, screen reader and mobile IME input.
      editContext: false,
    });
    editor.current = instance;
    const observer = new MutationObserver(() =>
      monaco.editor.setTheme(getTheme()),
    );
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["class", "data-theme"],
    });
    const listener = model.onDidChangeContent(() => {
      const text = model.getValue();
      if (text !== latest.current.value) latest.current.onChange(text);
    });
    return () => {
      observer.disconnect();
      listener.dispose();
      instance.dispose();
      model.dispose();
      editor.current = null;
    };
  }, [syntax, label]);
  useEffect(() => {
    if (editor.current && editor.current.getValue() !== value)
      editor.current.setValue(value);
  }, [value]);
  return <div ref={container} className="admin-template-editor" />;
}
