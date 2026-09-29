export type Issue = { path: string; message: string };
export type Ref = { kind: "course" | "deck" | "card"; id: string; path: string };
export type Counts = { courses: number; decks: number; cards: number; plans: number; sessions: number; unresolved: number };

export function formatSchemaErrors(ajvErrors: unknown[] | null | undefined): Issue[];
export function checkRules(bundle: any, now?: number): { errors: Issue[]; warnings: Issue[]; refs: Ref[]; counts: Counts };
