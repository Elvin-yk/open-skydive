"""Independent, read-only desktop witnesses for a native text buffer and toolbar."""
import json
import sys
import pyatspi as ax


def visit(node):
    try:
        if not node.getState().contains(ax.STATE_SHOWING) and node.getRoleName() != 'application':
            return
        if sys.argv[1] == 'editor' and node.getState().contains(ax.STATE_EDITABLE) and node.getState().contains(ax.STATE_MULTI_LINE):
            q = node.queryText()
            return {'text': q.getText(0, q.characterCount), 'application': node.getApplication().name}
        if sys.argv[1] == 'reload' and 'button' in node.getRoleName() and 'reload' in node.name.lower():
            r = node.queryComponent().getExtents(ax.DESKTOP_COORDS)
            return {'name': node.name, 'rect': [r.x, r.y, r.width, r.height]}
        for child in node:
            found = visit(child)
            if found:
                return found
    except Exception:
        return None


result = None
for app in ax.Registry.getDesktop(0):
    if ('mousepad' if sys.argv[1] == 'editor' else 'chrom') in app.name.lower():
        result = visit(app)
        if result:
            break
print(json.dumps(result))
