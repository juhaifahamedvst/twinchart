// TwinChart feed adapter entry (a separate bundle: global `TwinChartFeed`). The chart itself never knows about sockets.
export { createFeed } from './ws.ts';
export type { Feed, FeedEvent, FeedOptions, FeedSink, FeedStats, ServerMessage, SocketLike } from './ws.ts';
