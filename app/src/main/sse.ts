export async function* chunks(body: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      yield decoder.decode(value, { stream: true });
    }
    yield decoder.decode();
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

export async function* sseEvents(body: ReadableStream<Uint8Array>, limit: number): AsyncGenerator<string> {
  let pending = '';
  for await (const chunk of chunks(body)) {
    pending += chunk;
    let end: RegExpExecArray | null;
    while ((end = /\r?\n\r?\n/.exec(pending))) {
      if (end.index > limit) throw new Error('External model stream event is too large.');
      const data = pending.slice(0, end.index).split(/\r?\n/).filter((line) => line.startsWith('data:'))
        .map((line) => line.slice(5).replace(/^ /, '')).join('\n');
      pending = pending.slice(end.index + end[0].length);
      if (data) yield data;
    }
    if (pending.length > limit) throw new Error('External model stream event is too large.');
  }
  if (pending.trim()) throw new Error('External model sent an incomplete stream event.');
}
