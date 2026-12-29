import type { ComponentType } from 'react';
import type { DialogState, RegisteredDialog } from './dialog-plan.ts';

export type DialogComponent = ComponentType<{ readonly state: DialogState<unknown>; readonly dialog: RegisteredDialog<unknown> }>;

// The filename supplies the ID used by useDialog. Each module default-exports its component.
// Register IDs synchronously. Some dialogs live in page modules that need not load at startup.
const modules = import.meta.glob<DialogComponent>('./dialogs/*.dialog.ts', { import: 'default' });
export const builtinDialogLoaders: ReadonlyMap<string, () => Promise<DialogComponent>> = new Map(
  Object.entries(modules).map(([path, load]) => [path.slice('./dialogs/'.length, -'.dialog.ts'.length), load]),
);
