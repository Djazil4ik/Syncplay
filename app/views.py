import os
import re
import mimetypes
from pathlib import Path

from django.conf import settings
from django.http import (
    StreamingHttpResponse, JsonResponse,
    HttpResponseNotFound, HttpResponseBadRequest, Http404,
)
from django.views.decorators.http import require_GET
from django.shortcuts import render


# ─── helpers ────────────────────────────────────────────────────────────────

VIDEOS_DIR: Path = settings.VIDEOS_DIR
CHUNK_SIZE: int = settings.VIDEO_CHUNK_SIZE
ALLOWED_EXT = {'.mp4', '.webm', '.mkv', '.mov', '.avi'}


def _resolve_video(filename: str) -> Path:
    """Return absolute path; raise Http404 on traversal or unknown ext."""
    path = (VIDEOS_DIR / filename).resolve()
    if VIDEOS_DIR.resolve() not in path.parents:
        raise Http404('Invalid path')
    if path.suffix.lower() not in ALLOWED_EXT:
        raise Http404('Unsupported format')
    if not path.is_file():
        raise Http404('Video not found')
    return path


def _iter_file(f, start: int, length: int, chunk: int = CHUNK_SIZE):
    """Generator that yields `length` bytes starting at `start`."""
    f.seek(start)
    remaining = length
    while remaining > 0:
        data = f.read(min(chunk, remaining))
        if not data:
            break
        remaining -= len(data)
        yield data


# ─── views ──────────────────────────────────────────────────────────────────

def index(request):
    """Room list / lobby."""
    videos = [
        f.name for f in VIDEOS_DIR.iterdir()
        if f.suffix.lower() in ALLOWED_EXT
    ]
    return render(request, 'app/index.html', {'videos': videos})


def room(request, room_name: str):
    """Watch-party room."""
    video = request.GET.get('video', '')
    return render(request, 'app/room.html', {
        'room_name': room_name,
        'video': video,
    })


@require_GET
def stream_video(request, filename: str):
    """
    HTTP range-aware video streaming.
    Supports partial content (206) so the browser can seek.
    """
    path = _resolve_video(filename)
    file_size = path.stat().st_size
    mime, _ = mimetypes.guess_type(str(path))
    mime = mime or 'video/mp4'

    range_header = request.headers.get('Range', '').strip()

    if range_header:
        match = re.match(r'bytes=(\d+)-(\d*)', range_header)
        if not match:
            return HttpResponseBadRequest('Invalid Range header')

        start = int(match.group(1))
        end = int(match.group(2)) if match.group(2) else file_size - 1
        end = min(end, file_size - 1)
        length = end - start + 1

        f = open(path, 'rb')
        response = StreamingHttpResponse(
            _iter_file(f, start, length),
            status=206,
            content_type=mime,
        )
        response['Content-Range'] = f'bytes {start}-{end}/{file_size}'
        response['Content-Length'] = str(length)
    else:
        f = open(path, 'rb')
        response = StreamingHttpResponse(
            _iter_file(f, 0, file_size),
            status=200,
            content_type=mime,
        )
        response['Content-Length'] = str(file_size)

    response['Accept-Ranges'] = 'bytes'
    response['Cache-Control'] = 'no-cache'
    # Ngrok / browser CORS
    response['Access-Control-Allow-Origin'] = '*'
    return response


@require_GET
def video_list(request):
    """JSON list of available videos."""
    videos = [
        {
            'name': f.name,
            'size': f.stat().st_size,
            'url': f'/video/{f.name}',
        }
        for f in VIDEOS_DIR.iterdir()
        if f.suffix.lower() in ALLOWED_EXT
    ]
    return JsonResponse({'videos': sorted(videos, key=lambda v: v['name'])})
