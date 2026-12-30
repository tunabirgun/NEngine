# SPDX-License-Identifier: MIT
# Translated from three.js 0.187.0, src/core/EventDispatcher.js, shortened to the used part. Do not edit.
from ...js import Base, Obj, at, index_of, slice_of, splice, undefined

class EventDispatcher(Base):
    def addEventListener(self, type_, listener):
        if self._listeners is undefined:
            self._listeners = Obj()

        listeners = self._listeners

        if at(listeners, type_) is undefined:
            listeners[type_] = []

        if index_of(listeners[type_], listener) == -1:
            listeners[type_].append(listener)

    def removeEventListener(self, type_, listener):
        listeners = self._listeners

        if listeners is undefined:
            return

        listenerArray = at(listeners, type_)

        if listenerArray is not undefined:
            index = index_of(listenerArray, listener)

            if index != -1:
                splice(listenerArray, index, 1)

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

