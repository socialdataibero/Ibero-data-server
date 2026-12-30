import { createParamDecorator, type ExecutionContext } from '@nestjs/common';
import type { Response } from 'express';

/** Aborts when the client stops waiting: the connection closes before the answer is sent. */
export function signalOf(response: Response): AbortSignal {
  const controller = new AbortController();
  const stop = () => {
    if (!response.writableFinished) controller.abort();
  };
  if (response.closed) stop();
  else response.once('close', stop);
  return controller.signal;
}

/** The `AbortSignal` of the request, to stop work nobody is waiting for (`signalOf`). */
export const RequestSignal = createParamDecorator((_: unknown, context: ExecutionContext) =>
  signalOf(context.switchToHttp().getResponse<Response>()),
);
