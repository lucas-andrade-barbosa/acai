/** An error the caller may see. `code` picks the translated text in the app and on the web pages. */
export class HttpError extends Error {
  readonly status: number
  readonly code: string
  readonly retryAfter: number | undefined
  constructor(status: number, code: string, retryAfter?: number) {
    super(code)
    this.name = 'HttpError'
    this.status = status
    this.code = code
    this.retryAfter = retryAfter
  }
}
export const notFound = (): HttpError => new HttpError(404, 'not_found')
export const forbidden = (): HttpError => new HttpError(403, 'forbidden')
