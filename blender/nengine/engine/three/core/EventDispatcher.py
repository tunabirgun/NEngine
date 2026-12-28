# SPDX-License-Identifier: MIT
# Translated from three.js 0.187.0, src/core/EventDispatcher.js, shortened to the used part. Do not edit.
from ...js import Base, at, slice_of, undefined

class EventDispatcher(Base):
    def dispatchEvent(self, event):
        listeners = self._listeners

        if listeners is undefined:
            return

        listenerArray = at(listeners, event.type)

        if listenerArray is not undefined:
            event.target = self

            array = slice_of(listenerArray, 0)

            i = 0
            l = len(array)
            while i < l:
                array[i](event)
                i += 1

            event.target = None

