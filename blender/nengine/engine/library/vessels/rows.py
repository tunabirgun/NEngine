# SPDX-License-Identifier: MIT
# Translated from src/library/vessels/rows.js. Do not edit.
"""Variant rows of the vessel catalog. Sizes are museum measurements of one object of each type.
Mass is recorded where the museum weighed the piece (`rec`); the rest is computed from the
modelled wall (`calc`, about +-40% because the wall is assumed). `capacity` (m^3, to the lowest
point of the lip) is always computed from the inner profile.
"""
from ...js import Obj, freeze_data, from_entries, merge, omit, take, text, undefined
VESSEL_SOURCES = freeze_data(Obj(MET_74_51_355="The Metropolitan Museum of Art, 74.51.355, terracotta transport amphora, late 1st to mid-2nd century CE",
    MET_56_171_6="The Metropolitan Museum of Art, 56.171.6a, b, terracotta Panathenaic prize amphora, ca. 366/365 BCE",
    MET_1977_11_2="The Metropolitan Museum of Art, 1977.11.2, terracotta volute-krater, early 6th century BCE",
    MET_14_105_10="The Metropolitan Museum of Art, 14.105.10, terracotta hydria, ca. 530 BCE",
    MET_27_119_1="The Metropolitan Museum of Art, 27.119.1, maebyeong with lotus decoration, late 11th to early 12th century",
    MET_23_166="The Metropolitan Museum of Art, 23.166, albarello, 1515",
    MET_66_17="The Metropolitan Museum of Art, 66.17, black basalt vase, ca. 1780 (height and weight)",
    MET_96_17_10="The Metropolitan Museum of Art, 96.17.10, Favrile glass vase, 1893-96",
    MET_1986_408="The Metropolitan Museum of Art, 1986.408, Fazzoletto vase, ca. 1948 (dimensions and weight)",
    VAM_373_1883="Victoria and Albert Museum, 373-1883, kylix, late 6th century BC",
    VAM_C_8_1952="Victoria and Albert Museum, C.8-1952, vase, 1320-1350",
    VAM_CIRC_354_1931="Victoria and Albert Museum, CIRC.354-1931, flask, 1723-1735",
    VAM_C_103_1967="Victoria and Albert Museum, C.103-1967, mallet vase, 1250-1279",
    VAM_70_1866="Victoria and Albert Museum, 70-1866, Iznik bottle, ca. 1535-1540",
    VAM_134_1887="Victoria and Albert Museum, 134&A-1887, pair of Delft vases, 1685-1700",
    VAM_C_53_1992="Victoria and Albert Museum, C.53-1992, cased and etched glass vase, ca. 1904",
    VAM_C_250_1993="Victoria and Albert Museum, C.250-1993, stoneware vase, Dornburg, ca. 1923",
    VAM_C_189_2014="Victoria and Albert Museum, C.189-2014, stoneware vase with pitted glaze, ca. 1983",
    VAM_CIRC_207_1969="Victoria and Albert Museum, CIRC.207-1969, flat spade-shaped pot, 1968",
    VAM_CIRC_444_1963="Victoria and Albert Museum, CIRC.444-1963, Canberra glass vase, ca. 1960",
    VAM_CIRC_4_1955="Victoria and Albert Museum, CIRC.4-1955, glass vase with opaque white, Smaland, ca. 1954"))

def around(v, lo=undefined, hi=undefined, *_):
    return [v * lo, v * hi]

# One row: `size` [w, d, h] m, `kg` [value, basis], `litres` to the lip.
def row(key=undefined, opts=undefined, *_):
    size = opts.size
    kg = opts.kg
    litres = opts.litres
    src = opts.src
    glass = opts.glass
    if glass is undefined:
        glass = False
    skip = opts.skip
    if skip is undefined:
        skip = []
    rest = omit(opts, "size", "kg", "litres", "src", "glass", "skip")
    mass, basis = take(kg, 2)
    calc = basis != "rec"
    return merge(Obj(id=f"vessel.{text(key)}", family="vessel", form="glass" if glass else "ceramic",
        factory="createVessel", options=Obj(variant=key), status="original", src=[src], dims=Obj(w=size[0], d=size[1],
        h=size[2], basis="rec", src=src, range=Obj(w=around(size[0], 0.7, 1.35), d=around(size[1], 0.7, 1.35),
        h=around(size[2], 0.7, 1.35))), mass=Obj(value=mass, lo=mass * (0.6 if calc else 0.85),
        hi=mass * (1.4 if calc else 1.15), basis=basis, src="DESIGN" if calc else src),
        capacity=Obj(value=litres / 1000, lo=litres * 0.97 / 1000, hi=litres * 1.03 / 1000, basis="calc", src="DESIGN"),
        body=Obj(mesh=merge(Obj(glaze=Obj(mode="skip"), skin=Obj(mode="skip"), liquid=Obj(mode="skip")),
        from_entries([[k, Obj(mode="skip")] for k in skip])))), rest)

VESSEL_ROWS = [row("amphora_transport", Obj(label="Pointed transport amphora in an iron stand", eraStart=-100,
    eraEnd=200, culture=["roman"], style="transport", region="mediterranean", size=[0.284, 0.284, 1.098], kg=[16.45,
    "calc"], litres=32.27, materials=["earthenware"], src="MET_74_51_355",
    note="Cannot stand alone: use its stand, a wall behind it, or lay it down. Width is read from the photograph.")),
    row("amphora_panathenaic", Obj(label="Panathenaic prize amphora", eraStart=-530, eraEnd=-300, culture=["greek"],
    style="black_figure", region="attica", size=[0.375, 0.375, 0.705], kg=[8.2, "calc"], litres=33.41,
    materials=["earthenware"], src="MET_56_171_6",
    note="Tips at about 11 degrees empty or full, the least steady free-standing vessel here.")), row("krater_volute",
    Obj(label="Volute-krater for mixing wine and water", eraStart=-600, eraEnd=-320, culture=["greek"],
    style="black_figure", region="attica", size=[0.554, 0.454, 0.492], kg=[11.5, "calc"], litres=37.8,
    materials=["earthenware"], src="MET_1977_11_2")), row("hydria_attic", Obj(label="Three-handled water jar",
    eraStart=-560, eraEnd=-300, culture=["greek"], style="black_figure", region="attica", size=[0.406, 0.333, 0.483],
    kg=[5.75, "calc"], litres=17.08, materials=["earthenware"], src="MET_14_105_10")), row("kylix_attic",
    Obj(label="Stemmed drinking cup", eraStart=-580, eraEnd=-350, culture=["greek"], style="black_figure",
    region="attica", size=[0.284, 0.209, 0.091], kg=[0.418, "calc"], litres=1.084, materials=["earthenware"],
    src="VAM_373_1883",
    note="The record gives the bowl diameter and height; the span over the handles is read from the photograph.")),
    row("meiping_yuan", Obj(label="Meiping, blue and white", eraStart=1320, eraEnd=1500, culture=["chinese"],
    style="blue_and_white", region="jingdezhen", size=[0.22, 0.22, 0.356], kg=[2.875, "calc"], litres=6.05,
    materials=["porcelain"], src="VAM_C_8_1952")), row("maebyeong_goryeo", Obj(label="Maebyeong, grey-green celadon",
    eraStart=1050, eraEnd=1350, culture=["korean"], style="celadon", region="goryeo", size=[0.224, 0.224, 0.351],
    kg=[3.01, "calc"], litres=6.87, materials=["stoneware"], src="MET_27_119_1")), row("moon_flask_qing",
    Obj(label="Moon flask", eraStart=1723, eraEnd=1800, culture=["chinese"], style="overglaze_enamel",
    region="jingdezhen", size=[0.179, 0.111, 0.264], kg=[1.0, "calc"], litres=1.709, materials=["porcelain"],
    src="VAM_CIRC_354_1931", note="Flat body: it tips forwards and backwards long before it tips sideways.")),
    row("mallet_longquan", Obj(label="Mallet vase, Longquan celadon", eraStart=1200, eraEnd=1300, culture=["chinese"],
    style="celadon", region="longquan", size=[0.073, 0.073, 0.167], kg=[0.324, "calc"], litres=0.288,
    materials=["porcelain"], src="VAM_C_103_1967")), row("bottle_iznik",
    Obj(label="Long-necked bottle, blue and turquoise", eraStart=1530, eraEnd=1600, culture=["ottoman"], style="iznik",
    region="iznik", size=[0.155, 0.155, 0.39], kg=[1.165, "calc"], litres=1.804, materials=["fritware"],
    src="VAM_70_1866")), row("albarello_maiolica", Obj(label="Albarello, painted maiolica", eraStart=1450, eraEnd=1650,
    culture=["italian"], style="maiolica", region="italy", size=[0.132, 0.132, 0.252], kg=[1.23, "calc"], litres=1.93,
    materials=["earthenware"], src="MET_23_166")), row("gourd_delft", Obj(label="Double-gourd vase, tin-glazed",
    eraStart=1685, eraEnd=1720, culture=["dutch"], style="delft", region="delft", size=[0.105, 0.105, 0.21], kg=[0.409,
    "calc"], litres=0.538, materials=["earthenware"], src="VAM_134_1887")), row("urn_basalt",
    Obj(label="Black basalt urn on a solid plinth", eraStart=1770, eraEnd=1810, culture=["english"],
    style="neoclassical", region="staffordshire", size=[0.26, 0.212, 0.457], kg=[9.1, "rec"], litres=3.42,
    materials=["stoneware"], src="MET_66_17",
    note="Height and weight are recorded; the outline is a typical urn of the type, since no photograph was available.")),
    row("cameo_nancy", Obj(label="Cased and etched cameo glass", eraStart=1895, eraEnd=1914, culture=["french"],
    style="art_nouveau", region="nancy", glass=True, size=[0.148, 0.148, 0.375], kg=[2.12, "calc"], litres=0.997,
    materials=["sodaGlass"], src="VAM_C_53_1992")), row("favrile_flower", Obj(label="Fan-mouthed iridescent glass",
    eraStart=1893, eraEnd=1920, culture=["american"], style="art_nouveau", region="new_york", glass=True, size=[0.292,
    0.123, 0.359], kg=[1.37, "calc"], litres=1.716, materials=["sodaGlass"], src="MET_96_17_10")),
    row("fazzoletto_murano", Obj(label="Handkerchief vase", eraStart=1948, eraEnd=None, culture=["italian"],
    style="mid_century", region="murano", glass=True, size=[0.184, 0.178, 0.178], kg=[0.6, "rec"], litres=1.167,
    materials=["sodaGlass"], src="MET_1986_408")), row("pot_bauhaus", Obj(label="Reduced workshop pot", eraStart=1920,
    eraEnd=1932, culture=["german"], style="bauhaus", region="dornburg", size=[0.092, 0.092, 0.062], kg=[0.12, "calc"],
    litres=0.183, materials=["stoneware"], src="VAM_C_250_1993")), row("bottle_studio",
    Obj(label="Studio stoneware with pitted white glaze", eraStart=1960, eraEnd=None, culture=["british"],
    style="studio", region="london", size=[0.115, 0.115, 0.165], kg=[0.584, "calc"], litres=0.757,
    materials=["stoneware"], src="VAM_C_189_2014")), row("spade_form", Obj(label="Flattened spade form on a drum foot",
    eraStart=1965, eraEnd=1981, culture=["british"], style="studio", region="london", size=[0.194, 0.074, 0.328],
    kg=[1.22, "calc"], litres=1.764, materials=["stoneware"], src="VAM_CIRC_207_1969")), row("cylinder_glass",
    Obj(label="Straight cylinder, amethyst glass", eraStart=1955, eraEnd=None, culture=["british"], style="modernist",
    region="lemington", glass=True, size=[0.063, 0.063, 0.2], kg=[0.316, "calc"], litres=0.504, materials=["sodaGlass"],
    src="VAM_CIRC_444_1963")), row("bud_vase_smaland", Obj(label="Bud vase, clear glass over white", eraStart=1950,
    eraEnd=None, culture=["swedish"], style="mid_century", region="smaland", glass=True, size=[0.116, 0.116, 0.22],
    kg=[1.047, "calc"], litres=1.028, materials=["leadGlass"], src="VAM_CIRC_4_1955",
    note="Only the height is recorded; the diameter is read from the photograph.")), Obj(id="stand.amphora_ring",
    family="stand", label="Iron ring stand for a pointed amphora", factory="createAmphoraStand", eraStart=-400,
    eraEnd=None, culture=["roman", "greek"], style="plain", status="reconstruction", src=["DESIGN"], anchors=[],
    materials=["wroughtIron"], dims=Obj(w=0.476, d=0.548, h=0.438, basis="assumed", src="DESIGN", range=Obj(w=[0.38,
    0.75], d=[0.34, 0.66], h=[0.3, 0.62])), mass=Obj(value=3.8, lo=1.6, hi=6, basis="calc", src="DESIGN"),
    body=Obj(fallback="wroughtIron"))]
