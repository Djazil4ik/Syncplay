"""
SyncPlay WebSocket consumer.

Room state (authoritative):
  - video       : filename currently loaded
  - is_playing  : bool
  - position    : float (seconds, last known)
  - position_at : float (server timestamp when position was recorded)
  - host        : channel_name of host (first joiner)
  - viewers     : {channel_name: display_name}

Commands client → server (JSON):
  {type: "join",    name: "Alice"}
  {type: "play",    position: 12.4}
  {type: "pause",   position: 12.4}
  {type: "seek",    position: 42.0}
  {type: "load",    video: "movie.mp4"}
  {type: "ping"}                        # keep-alive / heartbeat

Events server → client (JSON):
  {type: "state",   ...full room state}
  {type: "sync",    is_playing, position, server_ts}
  {type: "chat",    name, text}
  {type: "viewers", count, list}
  {type: "error",   message}
"""

import time
import json
import logging

from channels.generic.websocket import AsyncJsonWebsocketConsumer

log = logging.getLogger(__name__)

# in-memory room registry  {room_name: RoomState}
ROOMS: dict[str, dict] = {}


def _now() -> float:
    return time.monotonic()


def _make_room() -> dict:
    return {
        'video': None,
        'source_type': 'file',  # 'file' | 'youtube'
        'is_playing': False,
        'position': 0.0,
        'position_at': _now(),
        'host': None,
        'viewers': {},  # channel_name → display_name
    }


def _current_position(room: dict) -> float:
    """Estimate current playback position accounting for elapsed time."""
    if room['is_playing']:
        elapsed = _now() - room['position_at']
        return room['position'] + elapsed
    return room['position']


class SyncConsumer(AsyncJsonWebsocketConsumer):

    # ── lifecycle ────────────────────────────────────────────────────────────

    async def connect(self):
        self.room_name = self.scope['url_route']['kwargs']['room_name'] #type: ignore
        self.group_name = f'room_{self.room_name}'
        self.display_name = 'Viewer'

        await self.channel_layer.group_add(self.group_name, self.channel_name)
        await self.accept()

        room = ROOMS.setdefault(self.room_name, _make_room())
        if room['host'] is None:
            room['host'] = self.channel_name

    async def disconnect(self, code):
        room = ROOMS.get(self.room_name)
        if room:
            room['viewers'].pop(self.channel_name, None)
            # Re-assign host if needed
            if room['host'] == self.channel_name:
                remaining = list(room['viewers'].keys())
                room['host'] = remaining[0] if remaining else None
            await self._broadcast_viewers(room)

        await self.channel_layer.group_discard(self.group_name, self.channel_name)

    # ── incoming messages ────────────────────────────────────────────────────

    async def receive_json(self, content):
        t = content.get('type')
        room = ROOMS.get(self.room_name)
        if room is None:
            return

        if t == 'join':
            await self._handle_join(room, content)
        elif t == 'play':
            await self._handle_play(room, content)
        elif t == 'pause':
            await self._handle_pause(room, content)
        elif t == 'seek':
            await self._handle_seek(room, content)
        elif t == 'load':
            await self._handle_load(room, content)
        elif t == 'ping':
            await self.send_json({'type': 'pong', 'ts': time.time()})
        elif t == 'chat':
            await self._handle_chat(room, content)

    # ── handlers ─────────────────────────────────────────────────────────────

    async def _handle_join(self, room, content):
        name = str(content.get('name', 'Viewer'))[:30]
        self.display_name = name
        room['viewers'][self.channel_name] = name

        # Send current state to the newcomer
        await self.send_json({
            'type': 'state',
            'video': room['video'],
            'source_type': room['source_type'],
            'is_playing': room['is_playing'],
            'position': _current_position(room),
            'is_host': room['host'] == self.channel_name,
            'server_ts': time.time(),
        })
        await self._broadcast_viewers(room)

    async def _handle_play(self, room, content):
        pos = float(content.get('position', _current_position(room)))
        room['is_playing'] = True
        room['position'] = pos
        room['position_at'] = _now()
        await self._broadcast_sync(room)

    async def _handle_pause(self, room, content):
        pos = float(content.get('position', _current_position(room)))
        room['is_playing'] = False
        room['position'] = pos
        room['position_at'] = _now()
        await self._broadcast_sync(room)

    async def _handle_seek(self, room, content):
        pos = float(content.get('position', 0))
        room['position'] = pos
        room['position_at'] = _now()
        await self._broadcast_sync(room)

    async def _handle_load(self, room, content):
        video = str(content.get('video', ''))
        source_type = str(content.get('source_type', 'file'))
        if source_type not in ('file', 'youtube'):
            source_type = 'file'
        room['video'] = video
        room['source_type'] = source_type
        room['is_playing'] = False
        room['position'] = 0.0
        room['position_at'] = _now()
        await self.channel_layer.group_send(self.group_name, {
            'type': 'room.load',
            'video': video,
            'source_type': source_type,
            'sender': self.display_name,
        })

    async def _handle_chat(self, room, content):
        text = str(content.get('text', ''))[:300]
        await self.channel_layer.group_send(self.group_name, {
            'type': 'room.chat',
            'name': self.display_name,
            'text': text,
        })

    # ── broadcast helpers ────────────────────────────────────────────────────

    async def _broadcast_sync(self, room):
        await self.channel_layer.group_send(self.group_name, {
            'type': 'room.sync',
            'is_playing': room['is_playing'],
            'position': room['position'],
            'position_at': room['position_at'],
            'server_ts': time.time(),
        })

    async def _broadcast_viewers(self, room):
        await self.channel_layer.group_send(self.group_name, {
            'type': 'room.viewers',
            'count': len(room['viewers']),
            'list': list(room['viewers'].values()),
        })

    # ── channel layer event handlers (group_send dispatch) ───────────────────

    async def room_sync(self, event):
        # Adjust position for network delay: assume ~50ms one-way
        elapsed_since_event = time.time() - event['server_ts']
        pos = event['position']
        if event['is_playing']:
            pos += elapsed_since_event
        await self.send_json({
            'type': 'sync',
            'is_playing': event['is_playing'],
            'position': pos,
            'server_ts': event['server_ts'],
        })

    async def room_load(self, event):
        await self.send_json({
            'type': 'load',
            'video': event['video'],
            'source_type': event.get('source_type', 'file'),
            'sender': event['sender'],
        })

    async def room_chat(self, event):
        await self.send_json({
            'type': 'chat',
            'name': event['name'],
            'text': event['text'],
        })

    async def room_viewers(self, event):
        await self.send_json({
            'type': 'viewers',
            'count': event['count'],
            'list': event['list'],
        })
