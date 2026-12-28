# SPDX-License-Identifier: MIT
# Translated from three.js 0.187.0, src/math/Matrix4.js, shortened to the used part. Do not edit.
import math
from ...js import Base, Error, at, div, get, put, text, undefined
from ..constants import WebGLCoordinateSystem, WebGPUCoordinateSystem
from .Vector3 import Vector3

class Matrix4(Base):
    def __init__(self, n11=undefined, n12=undefined, n13=undefined, n14=undefined, n21=undefined, n22=undefined,
            n23=undefined, n24=undefined, n31=undefined, n32=undefined, n33=undefined, n34=undefined, n41=undefined,
            n42=undefined, n43=undefined, n44=undefined):
        self.elements = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]

        if n11 is not undefined:
            self.set(n11, n12, n13, n14, n21, n22, n23, n24, n31, n32, n33, n34, n41, n42, n43, n44)

    def set(self, n11=undefined, n12=undefined, n13=undefined, n14=undefined, n21=undefined, n22=undefined,
            n23=undefined, n24=undefined, n31=undefined, n32=undefined, n33=undefined, n34=undefined, n41=undefined,
            n42=undefined, n43=undefined, n44=undefined):
        te = self.elements

        te[0] = n11

        te[4] = n12

        te[8] = n13

        te[12] = n14
        te[1] = n21
        te[5] = n22
        te[9] = n23
        te[13] = n24
        te[2] = n31
        te[6] = n32
        te[10] = n33
        te[14] = n34
        te[3] = n41
        te[7] = n42
        te[11] = n43
        te[15] = n44

        return self

    def identity(self):
        self.set(1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1)

        return self

    def clone(self, *_):
        return Matrix4().fromArray(self.elements)

    def copy(self, m, *_):
        te = self.elements
        me = m.elements

        te[0] = me[0]

        te[1] = me[1]

        te[2] = me[2]

        te[3] = me[3]
        te[4] = me[4]
        te[5] = me[5]
        te[6] = me[6]
        te[7] = me[7]
        te[8] = me[8]
        te[9] = me[9]
        te[10] = me[10]
        te[11] = me[11]
        te[12] = me[12]
        te[13] = me[13]
        te[14] = me[14]
        te[15] = me[15]

        return self

    def extractBasis(self, xAxis, yAxis, zAxis):
        if self.determinantAffine() == 0:
            xAxis.set(1, 0, 0)
            yAxis.set(0, 1, 0)
            zAxis.set(0, 0, 1)

            return self

        xAxis.setFromMatrixColumn(self, 0)
        yAxis.setFromMatrixColumn(self, 1)
        zAxis.setFromMatrixColumn(self, 2)

        return self

    def makeBasis(self, xAxis, yAxis, zAxis):
        self.set(xAxis.x, yAxis.x, zAxis.x, 0, xAxis.y, yAxis.y, zAxis.y, 0, xAxis.z, yAxis.z, zAxis.z, 0, 0, 0, 0, 1)

        return self

    def extractRotation(self, m):
        if m.determinantAffine() == 0:
            return self.identity()

        te = self.elements
        me = m.elements

        scaleX = div(1, _v1.setFromMatrixColumn(m, 0).length())
        scaleY = div(1, _v1.setFromMatrixColumn(m, 1).length())
        scaleZ = div(1, _v1.setFromMatrixColumn(m, 2).length())

        te[0] = me[0] * scaleX
        te[1] = me[1] * scaleX
        te[2] = me[2] * scaleX
        te[3] = 0

        te[4] = me[4] * scaleY
        te[5] = me[5] * scaleY
        te[6] = me[6] * scaleY
        te[7] = 0

        te[8] = me[8] * scaleZ
        te[9] = me[9] * scaleZ
        te[10] = me[10] * scaleZ
        te[11] = 0

        te[12] = 0
        te[13] = 0
        te[14] = 0
        te[15] = 1

        return self

    def makeRotationFromEuler(self, euler):
        te = self.elements

        x = euler.x
        y = euler.y
        z = euler.z
        a = math.cos(x)
        b = math.sin(x)
        c = math.cos(y)
        d = math.sin(y)
        e = math.cos(z)
        f = math.sin(z)

        if euler.order == "XYZ":
            ae = a * e
            af = a * f
            be = b * e
            bf = b * f

            te[0] = c * e
            te[4] = -c * f
            te[8] = d

            te[1] = af + be * d
            te[5] = ae - bf * d
            te[9] = -b * c

            te[2] = bf - ae * d
            te[6] = be + af * d
            te[10] = a * c
        elif euler.order == "YXZ":
            ce = c * e
            cf = c * f
            de = d * e
            df = d * f

            te[0] = ce + df * b
            te[4] = de * b - cf
            te[8] = a * d

            te[1] = a * f
            te[5] = a * e
            te[9] = -b

            te[2] = cf * b - de
            te[6] = df + ce * b
            te[10] = a * c
        elif euler.order == "ZXY":
            ce = c * e
            cf = c * f
            de = d * e
            df = d * f

            te[0] = ce - df * b
            te[4] = -a * f
            te[8] = de + cf * b

            te[1] = cf + de * b
            te[5] = a * e
            te[9] = df - ce * b

            te[2] = -a * d
            te[6] = b
            te[10] = a * c
        elif euler.order == "ZYX":
            ae = a * e
            af = a * f
            be = b * e
            bf = b * f

            te[0] = c * e
            te[4] = be * d - af
            te[8] = ae * d + bf

            te[1] = c * f
            te[5] = bf * d + ae
            te[9] = af * d - be

            te[2] = -d
            te[6] = b * c
            te[10] = a * c
        elif euler.order == "YZX":
            ac = a * c
            ad = a * d
            bc = b * c
            bd = b * d

            te[0] = c * e
            te[4] = bd - ac * f
            te[8] = bc * f + ad

            te[1] = f
            te[5] = a * e
            te[9] = -b * e

            te[2] = -d * e
            te[6] = ad * f + bc
            te[10] = ac - bd * f
        elif euler.order == "XZY":
            ac = a * c
            ad = a * d
            bc = b * c
            bd = b * d

            te[0] = c * e
            te[4] = -f
            te[8] = d * e

            te[1] = ac * f + bd
            te[5] = a * e
            te[9] = ad * f - bc

            te[2] = bc * f - ad
            te[6] = b * e
            te[10] = bd * f + ac

        te[3] = 0
        te[7] = 0
        te[11] = 0

        te[12] = 0
        te[13] = 0
        te[14] = 0
        te[15] = 1

        return self

    def makeRotationFromQuaternion(self, q):
        return self.compose(_zero, q, _one)

    def lookAt(self, eye, target=undefined, up=undefined):
        te = self.elements

        _z.subVectors(eye, target)

        if _z.lengthSq() == 0:
            _z.z = 1

        _z.normalize()
        _x.crossVectors(up, _z)

        if _x.lengthSq() == 0:
            if abs(up.z) == 1:
                _z.x += 0.0001
            else:
                _z.z += 0.0001

            _z.normalize()
            _x.crossVectors(up, _z)

        _x.normalize()
        _y.crossVectors(_z, _x)

        te[0] = _x.x

        te[4] = _y.x

        te[8] = _z.x
        te[1] = _x.y
        te[5] = _y.y
        te[9] = _z.y
        te[2] = _x.z
        te[6] = _y.z
        te[10] = _z.z

        return self

    def multiply(self, m):
        return self.multiplyMatrices(self, m)

    def premultiply(self, m):
        return self.multiplyMatrices(m, self)

    def multiplyMatrices(self, a, b):
        ae = a.elements
        be = b.elements
        te = self.elements

        a11 = ae[0]
        a12 = ae[4]
        a13 = ae[8]
        a14 = ae[12]
        a21 = ae[1]
        a22 = ae[5]
        a23 = ae[9]
        a24 = ae[13]
        a31 = ae[2]
        a32 = ae[6]
        a33 = ae[10]
        a34 = ae[14]
        a41 = ae[3]
        a42 = ae[7]
        a43 = ae[11]
        a44 = ae[15]

        b11 = be[0]
        b12 = be[4]
        b13 = be[8]
        b14 = be[12]
        b21 = be[1]
        b22 = be[5]
        b23 = be[9]
        b24 = be[13]
        b31 = be[2]
        b32 = be[6]
        b33 = be[10]
        b34 = be[14]
        b41 = be[3]
        b42 = be[7]
        b43 = be[11]
        b44 = be[15]

        te[0] = a11 * b11 + a12 * b21 + a13 * b31 + a14 * b41
        te[4] = a11 * b12 + a12 * b22 + a13 * b32 + a14 * b42
        te[8] = a11 * b13 + a12 * b23 + a13 * b33 + a14 * b43
        te[12] = a11 * b14 + a12 * b24 + a13 * b34 + a14 * b44

        te[1] = a21 * b11 + a22 * b21 + a23 * b31 + a24 * b41
        te[5] = a21 * b12 + a22 * b22 + a23 * b32 + a24 * b42
        te[9] = a21 * b13 + a22 * b23 + a23 * b33 + a24 * b43
        te[13] = a21 * b14 + a22 * b24 + a23 * b34 + a24 * b44

        te[2] = a31 * b11 + a32 * b21 + a33 * b31 + a34 * b41
        te[6] = a31 * b12 + a32 * b22 + a33 * b32 + a34 * b42
        te[10] = a31 * b13 + a32 * b23 + a33 * b33 + a34 * b43
        te[14] = a31 * b14 + a32 * b24 + a33 * b34 + a34 * b44

        te[3] = a41 * b11 + a42 * b21 + a43 * b31 + a44 * b41
        te[7] = a41 * b12 + a42 * b22 + a43 * b32 + a44 * b42
        te[11] = a41 * b13 + a42 * b23 + a43 * b33 + a44 * b43
        te[15] = a41 * b14 + a42 * b24 + a43 * b34 + a44 * b44

        return self

    def multiplyScalar(self, s):
        te = self.elements

        te[0] *= s

        te[4] *= s

        te[8] *= s

        te[12] *= s
        te[1] *= s
        te[5] *= s
        te[9] *= s
        te[13] *= s
        te[2] *= s
        te[6] *= s
        te[10] *= s
        te[14] *= s
        te[3] *= s
        te[7] *= s
        te[11] *= s
        te[15] *= s

        return self

    def determinant(self):
        te = self.elements

        n11 = te[0]
        n12 = te[4]
        n13 = te[8]
        n14 = te[12]
        n21 = te[1]
        n22 = te[5]
        n23 = te[9]
        n24 = te[13]
        n31 = te[2]
        n32 = te[6]
        n33 = te[10]
        n34 = te[14]
        n41 = te[3]
        n42 = te[7]
        n43 = te[11]
        n44 = te[15]

        t11 = n23 * n34 - n24 * n33
        t12 = n22 * n34 - n24 * n32
        t13 = n22 * n33 - n23 * n32

        t21 = n21 * n34 - n24 * n31
        t22 = n21 * n33 - n23 * n31
        t23 = n21 * n32 - n22 * n31

        return n11 * (n42 * t11 - n43 * t12 + n44 * t13) - n12 * (n41 * t11 - n43 * t21 + n44 * t22) + n13 * (n41 * t12
            - n42 * t21 + n44 * t23) - n14 * (n41 * t13 - n42 * t22 + n43 * t23)

    def determinantAffine(self):
        te = self.elements

        n11 = te[0]
        n12 = te[4]
        n13 = te[8]
        n21 = te[1]
        n22 = te[5]
        n23 = te[9]
        n31 = te[2]
        n32 = te[6]
        n33 = te[10]

        return n11 * (n22 * n33 - n23 * n32) - n12 * (n21 * n33 - n23 * n31) + n13 * (n21 * n32 - n22 * n31)

    def transpose(self):
        te = self.elements
        tmp = undefined

        tmp = te[1]

        te[1] = te[4]

        te[4] = tmp
        tmp = te[2]
        te[2] = te[8]
        te[8] = tmp
        tmp = te[6]
        te[6] = te[9]
        te[9] = tmp

        tmp = te[3]

        te[3] = te[12]

        te[12] = tmp
        tmp = te[7]
        te[7] = te[13]
        te[13] = tmp
        tmp = te[11]
        te[11] = te[14]
        te[14] = tmp

        return self

    def setPosition(self, x, y=undefined, z=undefined):
        te = self.elements

        if get(x, "isVector3"):
            te[12] = x.x
            te[13] = x.y
            te[14] = x.z
        else:
            te[12] = x
            te[13] = y
            te[14] = z

        return self

    def invert(self):
        te = self.elements
        n11 = te[0]
        n21 = te[1]
        n31 = te[2]
        n41 = te[3]
        n12 = te[4]
        n22 = te[5]
        n32 = te[6]
        n42 = te[7]
        n13 = te[8]
        n23 = te[9]
        n33 = te[10]
        n43 = te[11]
        n14 = te[12]
        n24 = te[13]
        n34 = te[14]
        n44 = te[15]
        t1 = n11 * n22 - n21 * n12
        t2 = n11 * n32 - n31 * n12
        t3 = n11 * n42 - n41 * n12
        t4 = n21 * n32 - n31 * n22
        t5 = n21 * n42 - n41 * n22
        t6 = n31 * n42 - n41 * n32
        t7 = n13 * n24 - n23 * n14
        t8 = n13 * n34 - n33 * n14
        t9 = n13 * n44 - n43 * n14
        t10 = n23 * n34 - n33 * n24
        t11 = n23 * n44 - n43 * n24
        t12 = n33 * n44 - n43 * n34

        det = t1 * t12 - t2 * t11 + t3 * t10 + t4 * t9 - t5 * t8 + t6 * t7

        if det == 0:
            return self.set(0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0)

        detInv = div(1, det)

        te[0] = (n22 * t12 - n32 * t11 + n42 * t10) * detInv
        te[1] = (n31 * t11 - n21 * t12 - n41 * t10) * detInv
        te[2] = (n24 * t6 - n34 * t5 + n44 * t4) * detInv
        te[3] = (n33 * t5 - n23 * t6 - n43 * t4) * detInv

        te[4] = (n32 * t9 - n12 * t12 - n42 * t8) * detInv
        te[5] = (n11 * t12 - n31 * t9 + n41 * t8) * detInv
        te[6] = (n34 * t3 - n14 * t6 - n44 * t2) * detInv
        te[7] = (n13 * t6 - n33 * t3 + n43 * t2) * detInv

        te[8] = (n12 * t11 - n22 * t9 + n42 * t7) * detInv
        te[9] = (n21 * t9 - n11 * t11 - n41 * t7) * detInv
        te[10] = (n14 * t5 - n24 * t3 + n44 * t1) * detInv
        te[11] = (n23 * t3 - n13 * t5 - n43 * t1) * detInv

        te[12] = (n22 * t8 - n12 * t10 - n32 * t7) * detInv
        te[13] = (n11 * t10 - n21 * t8 + n31 * t7) * detInv
        te[14] = (n24 * t2 - n14 * t4 - n34 * t1) * detInv
        te[15] = (n13 * t4 - n23 * t2 + n33 * t1) * detInv

        return self

    def scale(self, v, *_):
        te = self.elements
        x = v.x
        y = v.y
        z = v.z

        te[0] *= x

        te[4] *= y

        te[8] *= z
        te[1] *= x
        te[5] *= y
        te[9] *= z
        te[2] *= x
        te[6] *= y
        te[10] *= z
        te[3] *= x
        te[7] *= y
        te[11] *= z

        return self

    def getMaxScaleOnAxis(self):
        te = self.elements

        scaleXSq = te[0] * te[0] + te[1] * te[1] + te[2] * te[2]
        scaleYSq = te[4] * te[4] + te[5] * te[5] + te[6] * te[6]
        scaleZSq = te[8] * te[8] + te[9] * te[9] + te[10] * te[10]

        return math.sqrt(max(scaleXSq, scaleYSq, scaleZSq))

    def makeTranslation(self, x, y, z=undefined):
        if get(x, "isVector3"):
            self.set(1, 0, 0, x.x, 0, 1, 0, x.y, 0, 0, 1, x.z, 0, 0, 0, 1)
        else:
            self.set(1, 0, 0, x, 0, 1, 0, y, 0, 0, 1, z, 0, 0, 0, 1)

        return self

    def makeRotationX(self, theta):
        c = math.cos(theta)
        s = math.sin(theta)

        self.set(1, 0, 0, 0, 0, c, -s, 0, 0, s, c, 0, 0, 0, 0, 1)

        return self

    def makeRotationY(self, theta):
        c = math.cos(theta)
        s = math.sin(theta)

        self.set(c, 0, s, 0, 0, 1, 0, 0, -s, 0, c, 0, 0, 0, 0, 1)

        return self

    def makeRotationZ(self, theta):
        c = math.cos(theta)
        s = math.sin(theta)

        self.set(c, -s, 0, 0, s, c, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1)

        return self

    def makeRotationAxis(self, axis, angle):
        c = math.cos(angle)
        s = math.sin(angle)
        t = 1 - c
        x = axis.x
        y = axis.y
        z = axis.z
        tx = t * x
        ty = t * y

        self.set(tx * x + c, tx * y - s * z, tx * z + s * y, 0, tx * y + s * z, ty * y + c, ty * z - s * x, 0,
            tx * z - s * y, ty * z + s * x, t * z * z + c, 0, 0, 0, 0, 1)

        return self

    def makeScale(self, x, y, z=undefined):
        self.set(x, 0, 0, 0, 0, y, 0, 0, 0, 0, z, 0, 0, 0, 0, 1)

        return self

    def compose(self, position, quaternion=undefined, scale=undefined):
        te = self.elements

        x = quaternion._x
        y = quaternion._y
        z = quaternion._z
        w = quaternion._w
        x2 = x + x
        y2 = y + y
        z2 = z + z
        xx = x * x2
        xy = x * y2
        xz = x * z2
        yy = y * y2
        yz = y * z2
        zz = z * z2
        wx = w * x2
        wy = w * y2
        wz = w * z2

        sx = scale.x
        sy = scale.y
        sz = scale.z

        te[0] = (1 - (yy + zz)) * sx
        te[1] = (xy + wz) * sx
        te[2] = (xz - wy) * sx
        te[3] = 0

        te[4] = (xy - wz) * sy
        te[5] = (1 - (xx + zz)) * sy
        te[6] = (yz + wx) * sy
        te[7] = 0

        te[8] = (xz + wy) * sz
        te[9] = (yz - wx) * sz
        te[10] = (1 - (xx + yy)) * sz
        te[11] = 0

        te[12] = position.x
        te[13] = position.y
        te[14] = position.z
        te[15] = 1

        return self

    def decompose(self, position, quaternion, scale):
        te = self.elements

        position.x = te[12]
        position.y = te[13]
        position.z = te[14]

        det = self.determinantAffine()

        if det == 0:
            scale.set(1, 1, 1)
            quaternion.identity()

            return self

        sx = _v1.set(te[0], te[1], te[2]).length()
        sy = _v1.set(te[4], te[5], te[6]).length()
        sz = _v1.set(te[8], te[9], te[10]).length()

        if det < 0:
            sx = -sx

        _m1.copy(self)

        invSX = div(1, sx)
        invSY = div(1, sy)
        invSZ = div(1, sz)

        _m1.elements[0] *= invSX
        _m1.elements[1] *= invSX
        _m1.elements[2] *= invSX

        _m1.elements[4] *= invSY
        _m1.elements[5] *= invSY
        _m1.elements[6] *= invSY

        _m1.elements[8] *= invSZ
        _m1.elements[9] *= invSZ
        _m1.elements[10] *= invSZ

        quaternion.setFromRotationMatrix(_m1)

        scale.x = sx
        scale.y = sy
        scale.z = sz

        return self

    def makePerspective(self, left, right, top, bottom, near, far, coordinateSystem=undefined, reversedDepth=undefined):
        if coordinateSystem is undefined:
            coordinateSystem = WebGLCoordinateSystem
        if reversedDepth is undefined:
            reversedDepth = False
        te = self.elements

        x = div(2 * near, right - left)
        y = div(2 * near, top - bottom)

        a = div(right + left, right - left)
        b = div(top + bottom, top - bottom)

        c = d = undefined

        if reversedDepth:
            c = div(near, far - near)
            d = div(far * near, far - near)
        else:
            if coordinateSystem == WebGLCoordinateSystem:
                c = div(-(far + near), far - near)
                d = div(-2 * far * near, far - near)
            elif coordinateSystem == WebGPUCoordinateSystem:
                c = div(-far, far - near)
                d = div(-far * near, far - near)
            else:
                raise Error("THREE.Matrix4.makePerspective(): Invalid coordinate system: " + text(coordinateSystem))

        te[0] = x

        te[4] = 0

        te[8] = a

        te[12] = 0
        te[1] = 0
        te[5] = y
        te[9] = b
        te[13] = 0
        te[2] = 0
        te[6] = 0
        te[10] = c
        te[14] = d
        te[3] = 0
        te[7] = 0
        te[11] = -1
        te[15] = 0

        return self

    def makeOrthographic(self, left, right, top, bottom, near, far, coordinateSystem=undefined,
            reversedDepth=undefined):
        if coordinateSystem is undefined:
            coordinateSystem = WebGLCoordinateSystem
        if reversedDepth is undefined:
            reversedDepth = False
        te = self.elements

        x = div(2, right - left)
        y = div(2, top - bottom)

        a = div(-(right + left), right - left)
        b = div(-(top + bottom), top - bottom)

        c = d = undefined

        if reversedDepth:
            c = div(1, far - near)
            d = div(far, far - near)
        else:
            if coordinateSystem == WebGLCoordinateSystem:
                c = div(-2, far - near)
                d = div(-(far + near), far - near)
            elif coordinateSystem == WebGPUCoordinateSystem:
                c = div(-1, far - near)
                d = div(-near, far - near)
            else:
                raise Error("THREE.Matrix4.makeOrthographic(): Invalid coordinate system: " + text(coordinateSystem))

        te[0] = x

        te[4] = 0

        te[8] = 0

        te[12] = a
        te[1] = 0
        te[5] = y
        te[9] = 0
        te[13] = b
        te[2] = 0
        te[6] = 0
        te[10] = c
        te[14] = d
        te[3] = 0
        te[7] = 0
        te[11] = 0
        te[15] = 1

        return self

    def equals(self, matrix, *_):
        te = self.elements
        me = matrix.elements

        for i in range(16):
            if at(te, i) != at(me, i):
                return False

        return True

    def fromArray(self, array, offset=undefined):
        if offset is undefined:
            offset = 0
        for i in range(16):
            self.elements[i] = array[i + offset]

        return self

    def toArray(self, array=undefined, offset=undefined):
        if array is undefined:
            array = []
        if offset is undefined:
            offset = 0
        te = self.elements

        put(array, offset, te[0])
        put(array, offset + 1, te[1])
        put(array, offset + 2, te[2])
        put(array, offset + 3, te[3])

        put(array, offset + 4, te[4])
        put(array, offset + 5, te[5])
        put(array, offset + 6, te[6])
        put(array, offset + 7, te[7])

        put(array, offset + 8, te[8])
        put(array, offset + 9, te[9])
        put(array, offset + 10, te[10])
        put(array, offset + 11, te[11])

        put(array, offset + 12, te[12])
        put(array, offset + 13, te[13])
        put(array, offset + 14, te[14])
        put(array, offset + 15, te[15])

        return array
Matrix4.isMatrix4 = True

_v1 = Vector3()
_m1 = Matrix4()
_zero = Vector3(0, 0, 0)
_one = Vector3(1, 1, 1)
_x = Vector3()
_y = Vector3()
_z = Vector3()


# Written by hand: a product without the last row where it is 0 0 0 1, as in nearly every matrix here.
def _multiplyMatrices(self, a, b):
    a11, a21, a31, a41, a12, a22, a32, a42, a13, a23, a33, a43, a14, a24, a34, a44 = a.elements
    b11, b21, b31, b41, b12, b22, b32, b42, b13, b23, b33, b43, b14, b24, b34, b44 = b.elements
    if a41 == a42 == a43 == b41 == b42 == b43 == 0 and a44 == b44 == 1:
        self.elements[:] = (
            a11 * b11 + a12 * b21 + a13 * b31, a21 * b11 + a22 * b21 + a23 * b31, a31 * b11 + a32 * b21 + a33 * b31, 0,
            a11 * b12 + a12 * b22 + a13 * b32, a21 * b12 + a22 * b22 + a23 * b32, a31 * b12 + a32 * b22 + a33 * b32, 0,
            a11 * b13 + a12 * b23 + a13 * b33, a21 * b13 + a22 * b23 + a23 * b33, a31 * b13 + a32 * b23 + a33 * b33, 0,
            a11 * b14 + a12 * b24 + a13 * b34 + a14, a21 * b14 + a22 * b24 + a23 * b34 + a24,
            a31 * b14 + a32 * b24 + a33 * b34 + a34, 1)
        return self
    return _anyMatrices(self, a, b)


_anyMatrices, Matrix4.multiplyMatrices = Matrix4.multiplyMatrices, _multiplyMatrices
