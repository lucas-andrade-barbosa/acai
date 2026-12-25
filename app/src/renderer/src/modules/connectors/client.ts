/**
 * Keeps an app registration typed while connecting only if the connection is made: a refusal says nothing was saved,
 * and a wrong id must not stay behind with no field left to correct it.
 */
export async function connectWithClient<T>(
  typed: { save(): Promise<unknown>; forget(): Promise<unknown> } | null, connect: () => Promise<T>,
): Promise<T> {
  if (!typed) return connect()
  await typed.save()
  try { return await connect() } catch (refusal) {
    await typed.forget()
    throw refusal
  }
}
