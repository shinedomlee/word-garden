// Cloudflare Pages Function for every /api/* request. The logic lives in server/api.ts.
import { handle, type Env } from '../../server/api'

export const onRequest = (context: { request: Request; env: Env }) => handle(context.request, context.env)
