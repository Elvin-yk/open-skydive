"""Measure actual screen ink and submitted workspace images without network access."""
import base64
from io import BytesIO
import json
from pathlib import Path
import sys
import numpy as np
from PIL import Image


def rgb(image):
    return np.asarray(Image.open(image).convert('RGB'), dtype=np.int16)


def frames(item):
    if isinstance(item, list):
        for child in item:
            yield from frames(child)
    elif isinstance(item, dict):
        data = item.get('inlineData', item.get('inline_data'))
        if isinstance(data, dict) and 'data' in data:
            yield rgb(BytesIO(base64.b64decode(data['data'])))
        for child in item.values():
            yield from frames(child)


def marker(image):
    r, g, b = image.transpose(2, 0, 1)
    return int(((r > 210) & (g < 60) & (b > 145) & (b < 230)).sum())


def workspace(root):
    screens = []
    for request in root.glob('*.request'):
        for image in frames(json.loads(request.read_bytes())):
            h, w = image.shape[:2]
            screens.append(dict(request=request.name, width=w, height=h, outside=marker(image)))
    return dict(reference=marker(rgb(root / 'initial.png')), screens=screens)


def regions(points):
    # A caption is a separate connected component from the ring it labels.
    while points:
        work = [points.pop()]
        for x, y in work:
            for i in range(x-1, x+2):
                for j in range(y-1, y+2):
                    if (i, j) in points:
                        points.remove((i, j))
                        work.append((i, j))
        yield work


def guide(root, rect):
    x, y, width, height = rect
    cx, cy = x + width/2, y + height/2
    before = rgb(root / 'initial.png')
    marks = []
    for file in sorted(root.glob('guide-*.png')):
        current = rgb(file)
        # Compare the real browser toolbar with the clean frame. Require new
        # saturated ink surrounding the button, centered inside its AX bounds.
        diff = np.abs(current-before).max(axis=2)
        saturation = current.max(axis=2)-current.min(axis=2)
        yy, xx = np.where((diff > 60) & (saturation > 100))
        local = (abs(xx-cx) < 85) & (abs(yy-cy) < 65)
        for region in regions(set(zip(xx[local].tolist(), yy[local].tolist()))):
            if len(region) <= 65:
                continue
            xs, ys = np.array(region).T
            left, top, right, bottom = map(int, (min(xs), min(ys), max(xs), max(ys)))
            centered = x <= (left+right)/2 <= x+width and y <= (top+bottom)/2 <= y+height
            angles = np.arctan2(ys-cy, xs-cx)
            surrounds = np.histogram(angles, bins=8, range=(-np.pi,np.pi))[0].min() > 0
            marks.append(dict(frame=file.name, pixels=len(region), bounds=[left, top, right, bottom],
                              inside=bool(centered and surrounds)))
    return dict(rect=rect, marks=marks)


if __name__ == '__main__':
    directory = Path(sys.argv[1])
    result = json.loads((directory/'result.json').read_text())
    evidence = guide(directory, result['reload']['rect']) if result['id'] == 'P06' else workspace(directory)
    print(json.dumps(evidence, indent=2))
