# SPDX-License-Identifier: MIT
# Translated from three.js 0.187.0, src/renderers/shaders/ShaderChunk/default_vertex.glsl.js, shortened to the used part. Do not edit.
default_export = "\nvoid main() {\n\tgl_Position = projectionMatrix * modelViewMatrix * vec4( position, 1.0 );\n}\n"
