# SPDX-License-Identifier: GPL-3.0-or-later
"""Node construction shared by surfaces and geometry."""
import bpy


def drive(socket, expression, prop='default_value'):
    driver = socket.driver_add(prop).driver
    driver.expression = expression
    if not driver.is_simple_expression:
        raise ValueError(expression)


def image(name, rgba):
    h, w, _ = rgba.shape
    texture = bpy.data.images.new(name, w, h, alpha=True, float_buffer=True, is_data=True)
    texture.alpha_mode = 'CHANNEL_PACKED'
    texture.use_half_precision = False
    texture.pixels.foreach_set(rgba.ravel())
    texture.pack()
    return texture


def mix_float(g, factor, a, b):
    return g.node('ShaderNodeMix', {0: factor, 2: a, 3: b}, data_type='FLOAT', clamp_factor=True).outputs[0]


def mix_vector(g, factor, a, b, *, align_inputs=True):
    return g.node('ShaderNodeMix', {0: factor, 4: a, 5: b}, data_type='VECTOR',
                  clamp_factor=True, align_inputs=align_inputs).outputs[1]


def ramp(g, value, lo, hi, out_lo=0.0, out_hi=1.0, smooth=True):
    mode = 'SMOOTHSTEP' if smooth else 'LINEAR'
    return g.node('ShaderNodeMapRange', {0: value, 1: lo, 2: hi, 3: out_lo, 4: out_hi},
                  interpolation_type=mode, clamp=True).outputs[0]


class Graph:
    def __init__(self, tree):
        self.tree = tree
        self.levels = {}

    def connect(self, value, socket):
        if isinstance(value, bpy.types.NodeSocket):
            self.tree.links.new(value, socket)
        else:
            socket.default_value = value

    def node(self, kind, inputs=None, *, align_inputs=True, **options):
        n = self.tree.nodes.new(kind)
        for key, value in options.items():
            setattr(n, key, value)
        left = -1800
        for i, value in (inputs or {}).items():
            self.connect(value, n.inputs[i])
            if align_inputs and isinstance(value, bpy.types.NodeSocket):
                left = max(left, value.node.location.x + 220)
        n.location = left, self.levels.get(left, -400)
        self.levels[left] = n.location.y - 320
        return n

    def math(self, op, *args):
        return self.node('ShaderNodeMath', dict(enumerate(args)), operation=op).outputs[0]

    def vec(self, op, a, b=None):
        inputs = {0: a}
        if b is not None:
            inputs[3 if op == 'SCALE' else 1] = b
        n = self.node('ShaderNodeVectorMath', inputs, operation=op)
        return n.outputs[int(op in ('LENGTH', 'DOT_PRODUCT', 'DISTANCE'))]

    def xyz(self, x, y, z):
        return self.node('ShaderNodeCombineXYZ', {0: x, 1: y, 2: z}).outputs[0]

    def split(self, value):
        return self.node('ShaderNodeSeparateXYZ', {0: value}).outputs

    def value(self, name, default=0):
        v = self.node('ShaderNodeValue', name=name, label=name).outputs[0]
        v.default_value = default
        return v
