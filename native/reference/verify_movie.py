"""Verify a native MOV's video strip in Blender's sequencer."""

from pathlib import Path
import sys

import bpy


def verify(path: Path, width: int, height: int, frames: int, fps: int) -> None:
    scene = bpy.context.scene
    scene.render.fps, scene.render.fps_base = fps, 1.0
    editor = scene.sequence_editor_create()
    clip = editor.strips.new_movie("Movie", str(path.resolve(strict=True)), 1, 1)
    source = clip.elements[0]
    actual = (source.orig_width, source.orig_height, clip.content_duration, clip.duration,
              clip.fps, clip.alpha_mode)
    expected = (width, height, frames, frames, fps, "STRAIGHT")
    if actual != expected:
        raise ValueError(f"Expected {expected}, received {actual}")
    print(f"Blender {bpy.app.version_string} opened {width} × {height}, "
          f"{frames} frames at {fps} fps with straight alpha")


if __name__ == "__main__":
    filename, *parameters = sys.argv[sys.argv.index("--") + 1:]
    if len(parameters) != 4:
        raise ValueError("Expected movie, width, height, frame count and fps")
    verify(Path(filename), *map(int, parameters))
