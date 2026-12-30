# SPDX-License-Identifier: GPL-3.0-or-later
"""Cut fitted panels from the body rest surface, including matching weights at each hem."""
import bpy
import numpy as np

from .rig import C, material, object_in
from .wardrobe import covered_skin, simulate_cloth

OUTFITS = {
    'knit': ((.065, .20, .18), (.056, .069, .088)),
    'cardigan': ((.29, .075, .045), (.064, .086, .106)),
    'crew': ((.092, .139, .225), (.245, .158, .089)),
    'tee': ((.78, .74, .64), (.045, .086, .135)),
    'polo': ((.105, .245, .29), (.66, .51, .32)),
    'track': ((.04, .115, .145), (.033, .064, .071)),
    'varsity': ((.265, .044, .049), (.045, .065, .105)),
    'field': ((.154, .18, .087), (.106, .068, .046)),
    'waistcoat': ((.14, .115, .097), (.087, .073, .062)),
    'mariner': ((.74, .73, .58), (.032, .068, .118)),
}
OUTFIT_ITEMS = tuple((key, title, '') for key, title in zip(OUTFITS, (
    'Pine knit', 'Rust cardigan', 'Navy crew neck', 'Cotton tee and jeans',
    'Polo and chinos', 'Running kit', 'Varsity jacket', 'Field jacket',
    'Waistcoat and shirt', 'Striped sailor top'), strict=True))


def cut_allowances(samples):
    """Cut cuffs and hem once for the full range of wrist and knee motion."""
    result = {}
    lift = 0.
    for side, key in (('right', 'R'), ('left', 'L')):
        hands = np.stack([j['hand'+key][:3] for j in samples])
        forearm = hands[:, :, 3]-np.stack([j['forearm'+key][:3, 3] for j in samples])
        alignment = (forearm*hands[:, :, 2]).sum(axis=1)/np.maximum(np.linalg.norm(forearm, axis=1), 1e-8)
        result[side] = .014+.066*np.clip(.85-alignment.min(), 0., 1.)
        thigh = np.stack([j['shin'+key][:3, 3]-j['thigh'+key][:3, 3] for j in samples])
        lift = max(lift, np.clip((thigh[:, 1].max()+.34)/.10, 0., 1.))
    return result, lift


def _joint_group(obj, rig):
    """Localize deformation smoothing to the armpits and elbow creases."""
    group = obj.vertex_groups.new(name='Sleeve bends')
    pts = np.empty(3*len(obj.data.vertices), 'f')
    obj.data.vertices.foreach_get('co', pts)
    pts = pts.reshape(-1, 3)
    pts[:, 0] = abs(pts[:, 0])
    x, _, z = rig.data.bones['left_arm'].head_local
    h = pts[:, 2]-z
    armpit = np.clip((.138-abs(pts[:, 0]-x-.02))/.055, 0., 1.)
    armpit *= np.clip((h+.29)/.1, 0., 1.)*np.clip((.02-h)/.065, 0., 1.)
    elbow = np.linalg.norm(pts-rig.data.bones['left_elbow'].head_local, axis=1)
    weights = np.maximum(armpit, np.clip((.14-elbow)/.07, 0., 1.))
    for i in np.flatnonzero(weights):
        group.add([int(i)], float(weights[i]), 'REPLACE')
    return group.name


def _relax(obj, group, iterations, factor=.66):
    mod = obj.modifiers.new('Relax folds', 'SMOOTH')
    mod.vertex_group = group
    mod.factor = factor
    mod.iterations = iterations
    return mod


def _relax_bind_surface(body, rig, iterations):
    """Bake once in rest space so imported garments inherit the same surface."""
    group = _joint_group(body, rig)
    mod = _relax(body, group, iterations)
    original = rig.data.pose_position
    points = np.empty(3*len(body.data.vertices), 'f')
    try:
        rig.data.pose_position = 'REST'
        mesh = body.evaluated_get(bpy.context.evaluated_depsgraph_get()).data
        mesh.vertices.foreach_get('co', points)
    finally:
        rig.data.pose_position = original
        body.modifiers.remove(mod)
        body.vertex_groups.remove(body.vertex_groups[group])
    body.data.vertices.foreach_set('co', points)
    body.data.update()


def _panel(model, rig, collection, name, field, coords, cloth, trim, body, simulation=None, sleeves=None):
    # Clip the same quads and interpolate the same weights for every size.
    vertices, faces, slots, weights, lookup = [], [], [], [], {}

    def point(i, j):
        edge = (min(i, j), max(i, j))
        if edge not in lookup:
            u = field[i]/(field[i]-field[j]) if i != j else 0.
            lookup[edge] = len(vertices)
            vertices.append((1-u)*coords[i]+u*coords[j])
            weights.append((1-u)*model.weights[:, i]+u*model.weights[:, j])
        return lookup[edge]

    for quad in model.faces[field[model.faces].max(axis=1) >= 0]:
        polygon = []
        i = quad[-1]
        for j in quad:
            if field[i]*field[j] < 0:
                polygon.append(point(i, j))
            if field[j] >= 0:
                polygon.append(point(j, j))
            i = j
        if len(polygon) >= 3:
            faces.append(polygon)
            slots.append(int(field[quad].mean() < .022))
    mesh = bpy.data.meshes.new(name)
    mesh.from_pydata(np.array(vertices)@C.T, [], faces)
    mesh.materials.append(cloth)
    mesh.materials.append(trim)
    mesh.polygons.foreach_set('material_index', np.array(slots, 'i'))
    mesh.shade_smooth()
    obj = object_in(collection, name, mesh)
    obj.parent = rig
    for group, column in zip(model.names, np.array(weights).T):
        ids = np.flatnonzero(column > 0)
        if ids.size:
            vg = obj.vertex_groups.new(name=group)
            for i in ids:
                vg.add([int(i)], float(column[i]), 'REPLACE')
    obj.modifiers.new('Body', 'ARMATURE').object = rig
    if simulation is not None:
        simulate_cloth(obj, body, *simulation)
    if sleeves:
        group = _joint_group(obj, rig)
        _relax(obj, group, 15 if sleeves == 'short' else 55)
    fit = obj.modifiers.new('Skin clearance', 'SHRINKWRAP')
    fit.target = body
    fit.wrap_method = 'NEAREST_SURFACEPOINT'
    fit.wrap_mode = 'OUTSIDE'
    fit.offset = .005
    if sleeves:
        # The closest surface can change abruptly inside a bend. Relax
        # those offsets before turning the hem, less near a free short cuff.
        _relax(obj, group, 4 if sleeves == 'short' else 30, .60)
        if sleeves == 'long':
            # Restore clearance lost while smoothing the inner elbow.
            finish = obj.modifiers.new('Elbow clearance', 'SHRINKWRAP')
            finish.target = body
            finish.wrap_mode = 'OUTSIDE'
            finish.offset = fit.offset
    # Turn cut edges inward without an inner sheet, which would cross itself in the sleeve folds.
    hem = obj.modifiers.new('Hem', 'SOLIDIFY')
    hem.thickness = .001 if sleeves else .003
    hem.offset = -1
    hem.use_rim_only = True
    return obj


def _trim_lines(obj, axis, values):
    """Split the rest panels along the trim, interpolating skin weights at each cut. axis = 0, 1, 2 or any normal."""
    import bmesh
    mesh = obj.data
    bm = bmesh.new()
    try:
        bm.from_mesh(mesh)
        normal = np.eye(3)[axis] if isinstance(axis, int) else np.asarray(axis, float)
        normal, values = normal/np.linalg.norm(normal), [v/np.linalg.norm(normal) for v in values]
        for value in values:
            bmesh.ops.bisect_plane(bm, geom=[*bm.verts, *bm.edges, *bm.faces],
                                   dist=.00001, plane_co=normal*value, plane_no=normal)
        bm.to_mesh(mesh)
    finally:
        bm.free()
    mesh.update()


def dress_body(model, rig, body, collection, style, shoes=None, simulation=None, *, cuffs=None, lift=0.):
    from .gnm_shoes import boot_top
    top, bottom = OUTFITS[style]
    shirt = material('Wool', top, .91)
    rib = material('Rib knit', tuple(.63*c for c in top), .94)
    pants = material('Twill', bottom, .89)
    hem = material('Turn-up', tuple(.77*c for c in bottom), .91)
    leather = material('Leather', (.046, .027, .016), .55)
    p = model.vertices
    j = model.rest
    x, y, z = p.T
    waist = j['hips'][1]+.051
    ankle = j['left_foot'][1]
    # Wrist cuts are perpendicular to each forearm in the shaped A-pose.
    cuff = np.full(len(p), 1.)
    short = style in ('tee', 'polo', 'track')
    for side, sign in [('right', -1), ('left', 1)]:
        wrist = j[side+'_hand']
        forearm = j[side+'_elbow']-wrist
        arm = sign*x > .265
        if short:
            shoulder = j[side+'_arm']
            axis = shoulder-j[side+'_elbow']
            remaining = .085 if style == 'polo' else .135
            cuff[arm] = (p[arm]-j[side+'_elbow'])@(axis/np.linalg.norm(axis))-remaining
        else:
            cuff[arm] = (p[arm]-wrist)@(forearm/np.linalg.norm(forearm))-(cuffs[side] if cuffs else .014)
    shaft = boot_top(shoes) if shoes else 0.
    end = j['left_knee'][1]+.075 if style == 'track' else ankle+max(.008, shaft-.034)
    lower = np.minimum.reduce((waist+.018-y, y-end, .27-abs(x)))
    # Suppress skin detail underneath the fabric and leave room at the waistband.
    normals = np.empty(p.size, 'f')
    body.data.vertices.foreach_get('normal', normals)
    n = normals.reshape(-1, 3)@C
    widths = np.interp(y-waist, [-.06, .04, .20, .33, .5], [.017, .022, .019, .010, .008])
    widths = np.where(abs(x) > .255, np.interp(cuff, [0., .09, .31], [.007, .013, .010]), widths)
    if style in ('field', 'varsity'):
        widths += .008
    upper_points = p+n*widths[:, None]
    room = np.interp(y, [ankle, ankle+.14, waist-.18, waist], [.026, .020, .009, .008])
    if shaft:
        room = .007+(room-.007)*np.clip((y-ankle-shaft)/.07, 0., 1.)
    lower_points = p+n*room[:, None]
    # Bridge hollows in the knit across the front instead of tracing the chest.
    front = np.clip((z-.04)/.05, 0., 1.)*np.clip((.16-abs(x))/.05, 0., 1.)
    plane = np.interp(y-waist, [-.04, .1, .28, .38, .49], [.131, .147, .144, .123, .05])
    upper_points[:, 2] += front*np.maximum(0, plane-.90*x*x-upper_points[:, 2])
    # Relax folds in the knit, keeping every vertex outside its local body tangent plane.
    edges = model.faces.ravel()
    neighbours = np.roll(model.faces, -1, axis=1).ravel()
    count = np.bincount(edges, minlength=len(p)).clip(1)
    for cloth in (upper_points, lower_points):
        for _ in range(12):
            avg = np.column_stack([np.bincount(edges, weights=a[neighbours], minlength=len(p))/count for a in cloth.T])
            cloth += .48*(avg-cloth)
            cloth += np.maximum(.006-((cloth-p)*n).sum(1), 0.)[:, None]*n
    # Leave less excess fabric between the inner sleeves and flanks. The
    # clearance modifier still sets the distance from the animated skin.
    shoulder = j['left_arm']
    below = shoulder[1]-y
    inset = np.clip((.125-abs(abs(x)-shoulder[0]))/.04, 0., 1.)
    inset *= np.clip((below-.02)/.06, 0., 1.)*np.clip((.38-below)/.08, 0., 1.)
    upper_points += (p-upper_points)*(.72*inset[:, None])
    if not short:
        elbow = np.linalg.norm(np.column_stack((abs(x), y, z))-j['left_elbow'], axis=1)
        upper_points += (p-upper_points)*(.4*np.clip((.16-elbow)/.075, 0., 1.))[:, None]
    # Clip the neckline against the relaxed cloth itself to keep a continuous edge.
    collar = j['neck'][1]+.058-upper_points[:, 1]-.16*np.maximum(upper_points[:, 2], 0.)
    drop = {'field': .086, 'waistcoat': .025, 'polo': .033, 'track': .062}.get(style, .044)
    drop += lift*(.010-drop)
    upper = np.minimum(np.where(abs(x) > .265, cuff, y-waist+drop), collar)
    # Keep the visible skin beyond each hem and the original bind topology for refitting.
    covered = (np.maximum(upper, lower)[model.faces].min(axis=1) > .018)
    _relax_bind_surface(body, rig, 55 if short else 90)
    collider = covered_skin(body, covered)
    trousers = _panel(model, rig, collection, 'Shorts' if style == 'track' else 'Trousers',
                      lower, lower_points, pants, hem, collider)
    sweater = _panel(model, rig, collection, 'Knitwear', upper, upper_points, shirt, rib, collider, simulation,
                     sleeves='short' if short else 'long')
    sweater['ne_layer'], trousers['ne_layer'] = 'top', 'bottom'
    for mat in (shirt, pants, leather):
        body.data.materials.append(mat)
    slots = np.zeros(len(p), 'i')
    slots[lower > 0] = 2
    slots[(upper > 0) & (collar > .015)] = 1
    if shoes:
        slots[y < ankle+.056] = 3
    body.data.polygons.foreach_set('material_index', slots[model.faces[:, 0]])
    if style in ('crew', 'knit', 'tee'):
        return
    if simulation is None:
        if style == 'mariner':
            _trim_lines(sweater, 2, [waist-.015+i*.054+d for i in range(-2, 8) for d in (0., .021)])
        if style in ('varsity', 'cardigan', 'field', 'polo', 'waistcoat'):
            side = .19 if style == 'waistcoat' else .205
            _trim_lines(sweater, 0, [-side, -.014, .014, side])
            _trim_lines(sweater, 1, [-.057])
        # Oblique necklines are cut along their own line on both sides.
        for s in (-1, 1):
            if style == 'waistcoat':
                _trim_lines(sweater, (-1.74*s, 0, 1), [waist+.246])
            if style == 'polo':
                _trim_lines(sweater, (-.65*s, 0, 1), [waist+.32])
        if style == 'waistcoat':
            _trim_lines(sweater, 1, [0.])
        if style == 'polo':
            _trim_lines(sweater, 2, [waist+.268])
        if style == 'track':
            _trim_lines(sweater, 0, [-.19, .19])
            _trim_lines(sweater, 2, [waist+.28])
        if style == 'varsity':
            _trim_lines(sweater, 2, [waist-.014])
        if style == 'field':
            _trim_lines(sweater, 0, [-.137, -.043, .043, .137])
            _trim_lines(sweater, 2, [waist+h for h in (.002, .038, .16, .20)])
    accent = material('Contrast', (.028, .057, .103) if style == 'mariner' else (.82, .76, .62), .85)
    sweater.data.materials.append(accent)
    # Fit trims into the panels themselves so there are no loose coplanar patches.
    for poly in sweater.data.polygons:
        u, v, h = poly.center
        u, h = abs(u), h-waist
        if style == 'mariner':
            poly.material_index = 2 if -.123 < h < .383 and (h+.015) % .054 < .021 else 0
        if style == 'varsity' and (u > .205 or h < -.014):
            poly.material_index = 2
        if style == 'waistcoat' and (u > .19 or (v < 0 and h > .246+1.74*u)):
            poly.material_index = 2
        if style in ('cardigan', 'varsity', 'field', 'waistcoat', 'polo') and v < -.057:
            if u < .014 and (style != 'polo' or h > .268):
                poly.material_index = 1
            if style == 'field' and .043 < u < .137 and (.16 < h < .20 or .002 < h < .038):
                poly.material_index = 1
            if style == 'polo' and h > .32+.65*u:
                poly.material_index = 2
        if style == 'track' and u > .19 and h > .28:
            poly.material_index = 2
    if style == 'track':
        trousers.data.materials.append(accent)
        _trim_lines(trousers, 0, [-.13, .13])
        _trim_lines(trousers, 1, [-.024, .024])
        for poly in trousers.data.polygons:
            if abs(poly.center.x) > .13 and abs(poly.center.y) < .024:
                poly.material_index = 2
