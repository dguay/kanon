import type { SelectOption, WizardPrompts } from "../../src/cli/wizard.js";

interface ScriptedAnswers {
  readonly select?: (message: string, initialValue: string | undefined, options: readonly SelectOption<string>[]) => string;
  readonly multiselect?: (message: string, initialValues: readonly string[] | undefined) => readonly string[];
  readonly text?: (message: string, initialValue: string | undefined) => string;
  readonly confirm?: (message: string, initialValue: boolean | undefined) => boolean;
}

export function createScriptedPrompts(answers: ScriptedAnswers = {}): WizardPrompts {
  return {
    intro: () => {},
    outro: () => {},
    note: () => {},
    cancel: () => {},
    logStep: () => {},
    logSuccess: () => {},
    logError: () => {},
    select: <T extends string>(opts: {
      readonly message: string;
      readonly initialValue?: T;
      readonly options: readonly SelectOption<T>[];
    }): Promise<T> => {
      const picked = answers.select?.(opts.message, opts.initialValue, opts.options);
      if (picked !== undefined) {
        const matched = opts.options.find((o) => o.value === picked);
        if (matched !== undefined) {
          return Promise.resolve(matched.value);
        }
      }
      if (opts.initialValue !== undefined) {
        return Promise.resolve(opts.initialValue);
      }
      const first = opts.options[0];
      if (first === undefined) {
        return Promise.reject(new Error(`No options provided for select: ${opts.message}`));
      }
      return Promise.resolve(first.value);
    },
    multiselect: <T extends string>(opts: {
      readonly message: string;
      readonly initialValues?: readonly T[];
      readonly options: readonly SelectOption<T>[];
    }): Promise<readonly T[]> => {
      const picked = answers.multiselect?.(opts.message, opts.initialValues);
      if (picked !== undefined) {
        const pickedSet = new Set(picked);
        return Promise.resolve(opts.options.filter((o) => pickedSet.has(o.value)).map((o) => o.value));
      }
      return Promise.resolve(opts.initialValues ?? []);
    },
    text: (opts: { readonly message: string; readonly initialValue?: string }): Promise<string> => {
      const val = answers.text?.(opts.message, opts.initialValue);
      return Promise.resolve(val ?? opts.initialValue ?? "");
    },
    confirm: (opts: { readonly message: string; readonly initialValue?: boolean }): Promise<boolean> => {
      const val = answers.confirm?.(opts.message, opts.initialValue);
      return Promise.resolve(val ?? opts.initialValue ?? true);
    },
  };
}
