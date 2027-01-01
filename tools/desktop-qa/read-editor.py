"""Read one disposable editor's actual buffer without taking focus or sending keys."""

import json
import sys

import pyatspi as atspi


def read_buffer(pid):
    def search(node):
        state = node.getState()
        if (state.contains(atspi.STATE_EDITABLE) and state.contains(atspi.STATE_MULTI_LINE)
                and state.contains(atspi.STATE_SHOWING)):
            editor = node.queryText()
            return {
                "text": editor.getText(0, editor.characterCount),
                "ranges": [list(editor.getSelection(i)) for i in range(editor.getNSelections())],
            }
        for child in node:
            result = search(child)
            if result is not None:
                return result
        return None

    for app in atspi.Registry.getDesktop(0):
        if app.get_process_id() == pid:
            return search(app)
    return None


print(json.dumps(read_buffer(int(sys.argv[1]))))
