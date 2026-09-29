declare const validate: ((data: unknown) => boolean) & { errors?: unknown[] | null };
export default validate;
