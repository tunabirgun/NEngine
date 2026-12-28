# SPDX-License-Identifier: MIT
# Translated from three.js 0.187.0, src/utils.js, shortened to the used part. Do not edit.
from ..js import Obj, get, has, join, length, shift, text

def arrayNeedsUint32(array, *_):
    i = length(array) - 1
    while i >= 0:
        if array[i] >= 65535:
            return True
        i -= 1

    return False

def createElementNS(name, *_):
    return document.createElementNS("http://www.w3.org/1999/xhtml", name)

_cache = Obj()

_setConsoleFunction = None

def log(*params):
    params = list(params)
    message = "THREE." + text(shift(params))

    if _setConsoleFunction:
        _setConsoleFunction("log", message, *params)
    else:
        print(message, *params)

def enhanceLogMessage(params):
    message = params[0]

    if isinstance(message, str) and message.startswith("TSL:"):
        stackTrace = params[1]

        if stackTrace and get(stackTrace, "isStackTrace"):
            params[0] += " " + text(stackTrace.getLocation())
        else:
            params[1] = "Stack trace not available. Enable \"THREE.Node.captureStackTrace\" to capture stack traces."

    return params

def warn(*params):
    params = list(params)
    params = enhanceLogMessage(params)

    message = "THREE." + text(shift(params))

    if _setConsoleFunction:
        _setConsoleFunction("warn", message, *params)
    else:
        stackTrace = params[0]

        if stackTrace and get(stackTrace, "isStackTrace"):
            print(stackTrace.getError(message))
        else:
            print(message, *params)

def error(*params):
    params = list(params)
    params = enhanceLogMessage(params)

    message = "THREE." + text(shift(params))

    if _setConsoleFunction:
        _setConsoleFunction("error", message, *params)
    else:
        stackTrace = params[0]

        if stackTrace and get(stackTrace, "isStackTrace"):
            print(stackTrace.getError(message))
        else:
            print(message, *params)

def warnOnce(*params):
    params = list(params)
    message = join(params, " ")

    if has(_cache, message):
        return

    _cache[message] = True

    warn(*params)

