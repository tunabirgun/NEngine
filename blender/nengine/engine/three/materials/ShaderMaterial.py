# SPDX-License-Identifier: MIT
# Translated from three.js 0.187.0, src/materials/ShaderMaterial.js, shortened to the used part. Do not edit.
from ...js import Obj, assign, at, get, keys, undefined
from .Material import Material
from ..renderers.shaders.UniformsUtils import cloneUniforms, cloneUniformsGroups
from ..math.Color import Color
from ..math.Vector2 import Vector2
from ..math.Vector3 import Vector3
from ..math.Vector4 import Vector4
from ..math.Matrix3 import Matrix3
from ..math.Matrix4 import Matrix4

from ..renderers.shaders.ShaderChunk.default_vertex_glsl import default_export as default_vertex
from ..renderers.shaders.ShaderChunk.default_fragment_glsl import default_export as default_fragment

class ShaderMaterial(Material):
    def __init__(self, parameters=undefined):
        super().__init__()

        self.isShaderMaterial = True

        self.type = "ShaderMaterial"

        self.defines = Obj()

        self.uniforms = Obj()

        self.uniformsGroups = []

        self.vertexShader = default_vertex

        self.fragmentShader = default_fragment

        self.linewidth = 1

        self.wireframe = False

        self.wireframeLinewidth = 1

        self.fog = False

        self.lights = False

        self.clipping = False

        self.forceSinglePass = True

        self.extensions = Obj(clipCullDistance=False, multiDraw=False)

        self.defaultAttributeValues = Obj(color=[1, 1, 1], uv=[0, 0], uv1=[0, 0])

        self.index0AttributeName = undefined

        self.uniformsNeedUpdate = False

        self.glslVersion = None

        if parameters is not undefined:
            self.setValues(parameters)

    def copy(self, source, *_):
        super().copy(source)

        self.fragmentShader = source.fragmentShader
        self.vertexShader = source.vertexShader

        self.uniforms = cloneUniforms(source.uniforms)
        self.uniformsGroups = cloneUniformsGroups(source.uniformsGroups)

        self.defines = assign(Obj(), source.defines)

        self.wireframe = source.wireframe
        self.wireframeLinewidth = source.wireframeLinewidth

        self.fog = source.fog
        self.lights = source.lights
        self.clipping = source.clipping

        self.extensions = assign(Obj(), source.extensions)

        self.glslVersion = source.glslVersion

        self.defaultAttributeValues = assign(Obj(), source.defaultAttributeValues)

        self.index0AttributeName = source.index0AttributeName

        self.uniformsNeedUpdate = source.uniformsNeedUpdate

        return self

    def toJSON(self, meta=undefined, *_):
        data = super().toJSON(meta)

        data.glslVersion = self.glslVersion
        data.uniforms = Obj()

        for name in keys(self.uniforms):
            uniform = at(self.uniforms, name)
            value = uniform.value

            if value and get(value, "isTexture"):
                data.uniforms[name] = Obj(type="t", value=value.toJSON(meta).uuid)
            elif value and get(value, "isColor"):
                data.uniforms[name] = Obj(type="c", value=value.getHex())
            elif value and get(value, "isVector2"):
                data.uniforms[name] = Obj(type="v2", value=value.toArray())
            elif value and get(value, "isVector3"):
                data.uniforms[name] = Obj(type="v3", value=value.toArray())
            elif value and get(value, "isVector4"):
                data.uniforms[name] = Obj(type="v4", value=value.toArray())
            elif value and get(value, "isMatrix3"):
                data.uniforms[name] = Obj(type="m3", value=value.toArray())
            elif value and get(value, "isMatrix4"):
                data.uniforms[name] = Obj(type="m4", value=value.toArray())
            else:
                data.uniforms[name] = Obj(value=value)

        if len(keys(self.defines)) > 0:
            data.defines = self.defines

        data.vertexShader = self.vertexShader
        data.fragmentShader = self.fragmentShader

        data.lights = self.lights
        data.clipping = self.clipping

        extensions = Obj()

        for key in keys(self.extensions):
            if at(self.extensions, key) is True:
                extensions[key] = True

        if len(keys(extensions)) > 0:
            data.extensions = extensions

        return data

    def fromJSON(self, json, textures=undefined):
        super().fromJSON(json, textures)

        if json.uniforms is not undefined:
            for name in keys(json.uniforms):
                uniform = at(json.uniforms, name)

                self.uniforms[name] = Obj()

                case = uniform.type
                if case == "t":
                    at(self.uniforms, name).value = at(textures, uniform.value) or None
                elif case == "c":
                    at(self.uniforms, name).value = Color().setHex(uniform.value)
                elif case == "v2":
                    at(self.uniforms, name).value = Vector2().fromArray(uniform.value)
                elif case == "v3":
                    at(self.uniforms, name).value = Vector3().fromArray(uniform.value)
                elif case == "v4":
                    at(self.uniforms, name).value = Vector4().fromArray(uniform.value)
                elif case == "m3":
                    at(self.uniforms, name).value = Matrix3().fromArray(uniform.value)
                elif case == "m4":
                    at(self.uniforms, name).value = Matrix4().fromArray(uniform.value)
                else:
                    at(self.uniforms, name).value = uniform.value

        if json.defines is not undefined:
            self.defines = json.defines
        if json.vertexShader is not undefined:
            self.vertexShader = json.vertexShader
        if json.fragmentShader is not undefined:
            self.fragmentShader = json.fragmentShader
        if json.glslVersion is not undefined:
            self.glslVersion = json.glslVersion

        if json.extensions is not undefined:
            for key in keys(json.extensions):
                self.extensions[key] = at(json.extensions, key)

        if json.lights is not undefined:
            self.lights = json.lights
        if json.clipping is not undefined:
            self.clipping = json.clipping

        return self

