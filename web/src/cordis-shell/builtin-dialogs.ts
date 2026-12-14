import type { ComponentType } from 'react';
import type { DialogState, RegisteredDialog } from './dialog-plan.ts';

export type DialogComponent = ComponentType<{ readonly state: DialogState<unknown>; readonly dialog: RegisteredDialog<unknown> }>;

// The filename supplies the ID used by useDialog. Each module default-exports its component.
// Eager loading keeps each dialog ready on the first render.
const modules = import.meta.glob<DialogComponent>('./dialogs/*.dialog.ts', { eager: true, import: 'default' });
export const builtinDialogComponents: ReadonlyMap<string, DialogComponent> = new Map(
  Object.entries(modules).map(([path, component]) => [path.slice('./dialogs/'.length, -'.dialog.ts'.length), component]),
);
