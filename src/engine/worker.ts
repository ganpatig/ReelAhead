// The engine's thread.
import {Engine} from './engine.ts';
import {LocalSink, RemoteSink, type Sink} from './sink.ts';
import type {FromEngine, ToEngine} from './talk.ts';

const tell = (m: FromEngine, give: Transferable[] = []): void => (self as unknown as Worker).postMessage(m, give);
let engine: Engine | null = null;

self.onmessage = ({data}: MessageEvent<ToEngine>): void => {
  switch (data.is) {
    case 'open': {
      let sink: Sink;
      if (data.sink) sink = new RemoteSink(data.sink);
      else {
        const local = new LocalSink();
        const {handle} = local.source;
        tell({is: 'source', handle}, [handle]);
        sink = local;
      }
      engine = new Engine(data.task, data.page, sink, tell);
      // For looking into it from the browser's own tools.
      Object.assign(self, {engine});
      void engine.open();
      break;
    }
    case 'time': engine?.time(data.at, data.isPlaying, data.isWaiting, data.pace); break;
    case 'seek': engine?.seek(data.at); break;
    case 'site': engine?.follow(data.site); break;
    case 'choose': void engine?.choose(data.kind, data.id); break;
    case 'wishes': engine?.wish(data.wishes); break;
    case 'add': void engine?.add(data.streams); break;
    case 'preview': void engine?.preview(data.at, data.id, data.width); break;
    case 'save': void engine?.save(); break;
    case 'stop saving': engine?.stopSaving(); break;
    case 'close': void engine?.close().then(() => self.close()); break;
  }
};
