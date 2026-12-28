# SPDX-License-Identifier: GPL-3.0-or-later
"""Option tables, measured limits and sourced presets for all 17 books, written media and writing instruments."""
from .finishes import (
    COL_AMBER, COL_CHARCOAL, COL_COBALT, COL_CREAM, COL_CRIMSON, COL_FOREST,
    COL_GOLD, COL_IVORY, COL_MAHOGANY, COL_NAVY, COL_OCHRE, COL_OXBLOOD,
    COL_PLUM, COL_SAGE, COL_SAND, COL_SLATE, COL_TEAL, COL_TERRACOTTA, COL_WALNUT,
    FINISH_CERAMIC, FINISH_FABRIC, FINISH_METAL, FINISH_STONE, FINISH_WOOD,
    M, enrich_spec,
)
from .objects import ObjectSpec

BOOKS_HOME = 'Props/Books and writing'

ARTISAN_STYLES = (
    'Folio Tome', 'Medieval Pigskin', 'Vellum Gothic', 'Scholar Calf',
    'Seme French Calf', 'Leather Raised Bands', 'Half-Leather Marbled',
    'Quarter-Leather Marbled', 'Worn Octavo', 'Paper Boards',
    'Victorian Cloth', 'Buckram Cloth', 'Modern Cloth', 'Dust Jacket',
)
ARTISAN_STYLE_TO_JS = {
    'Folio Tome': 'folio_tome',
    'Medieval Pigskin': 'medieval_pigskin',
    'Vellum Gothic': 'vellum_gothic',
    'Scholar Calf': 'scholar_calf',
    'Seme French Calf': 'seme_french_calf',
    'Leather Raised Bands': 'leather_raised_bands',
    'Half-Leather Marbled': 'half_leather_marbled',
    'Quarter-Leather Marbled': 'quarter_leather_marbled',
    'Worn Octavo': 'worn_octavo',
    'Paper Boards': 'paper_boards',
    'Victorian Cloth': 'victorian_cloth',
    'Buckram Cloth': 'buckram_cloth',
    'Modern Cloth': 'modern_cloth',
    'Dust Jacket': 'dust_jacket',
}

CODEX_VARIANTS = (
    'Monumental Codex (700)', 'Book of Hours (1410)', 'Press Folio (1455)',
    'Quarto (1600)', 'Printed Folio (1623)', 'Octavo (1720)',
    'Royal Hardback', 'B-Format Paperback', 'A-Format Paperback', 'Bound Notebook (1900)',
)
CODEX_TO_JS = {
    'Monumental Codex (700)': 'book.monumental_codex_700',
    'Book of Hours (1410)': 'book.book_of_hours_1410',
    'Press Folio (1455)': 'book.press_folio_1455',
    'Quarto (1600)': 'book.quarto_1600',
    'Printed Folio (1623)': 'book.printed_folio_1623',
    'Octavo (1720)': 'book.octavo_1720',
    'Royal Hardback': 'book.royal_hardback',
    'B-Format Paperback': 'book.b_format_paperback',
    'A-Format Paperback': 'book.a_format_paperback',
    'Bound Notebook (1900)': 'book.bound_notebook_1900',
}

WRITING_TOOLS = (
    'Goose Quill', 'Dip Pen', 'Cedar Pencil', 'Ballpoint Pen',
    'Felt Marker', 'Chalk Stick', 'Bronze Stylus', 'Touch Stylus',
)
WRITING_TO_JS = {
    'Goose Quill': 'quill',
    'Dip Pen': 'dip_pen',
    'Cedar Pencil': 'pencil',
    'Ballpoint Pen': 'ballpoint',
    'Felt Marker': 'felt_marker',
    'Chalk Stick': 'chalk',
    'Bronze Stylus': 'bronze_stylus',
    'Touch Stylus': 'touch_stylus',
}

BOOK_ERAS = ('All Periods', 'Medieval', 'Early Modern', 'Victorian', 'Mid-Century', 'Contemporary')
BOOK_ERA_TO_JS = {
    'All Periods': None,
    'Medieval': 'medieval',
    'Early Modern': 'early_modern',
    'Victorian': 'victorian',
    'Mid-Century': 'mid_century',
    'Contemporary': 'modern',
}

SEAL_WAXES = ('Scarlet Sealing Wax', 'Royal Gold', 'Forest Wax', 'Midnight Wax', 'Black Mourning')
SEAL_WAX_TO_HEX = {
    'Scarlet Sealing Wax': '#8A1C1C',
    'Royal Gold': '#A88232',
    'Forest Wax': '#1F4B32',
    'Midnight Wax': '#1E2C4A',
    'Black Mourning': '#242224',
}


def build_books_writing_specs(Field):
    """Return all 17 ObjectSpec rows for Books, Written Media and Writing Instruments."""
    specs = []

    specs.append(ObjectSpec(
        kind='artisan_book',
        label='Bound Artisan Book',
        home=BOOKS_HOME,
        subgroup='Books',
        route='artisan_book/createArtisanBook',
        factory='createArtisanBook',
        default_preset='Leather Raised Bands',
        fields=(
            Field('style', 'Binding Style', 'choice', ARTISAN_STYLES, 'Leather Raised Bands', 'Form', 2,
                  {'Medieval Vellum Flat': 'Vellum Gothic', 'Victorian Cloth': 'Victorian Cloth'},
                  'Choose among fourteen historical leather, vellum, marbled and cloth bookbindings'),
            Field('orientation', 'Posture', 'choice', ('Standing Upright', 'Lying Flat'), 'Standing Upright', 'Pose', 2,
                  {'Medieval Vellum Flat': 'Lying Flat'},
                  'Stand the volume upright on a shelf or lay it flat showing the front board'),
            Field('height', 'Height', 'm', (0.16, 0.42), 0.254, 'Size', 2,
                  {'Medieval Vellum Flat': 0.34, 'Victorian Cloth': 0.21},
                  'Set the head-to-tail height of the bound volume'),
            Field('thickness', 'Spine Thickness', 'm', (0.018, 0.085), 0.042, 'Size', 3,
                  {'Medieval Vellum Flat': 0.068, 'Victorian Cloth': 0.032},
                  'Set the total width across the spine and boards'),
            Field('wear', 'Edge Wear', '%', (0.0, 100.0), 25.0, 'Finish', 3,
                  {'Medieval Vellum Flat': 65.0, 'Victorian Cloth': 15.0},
                  'Rub the spine joints, corners and gilt tooling'),
            Field('ribbon', 'Silk Ribbon', 'bool', (False, True), True, 'Detail', 3,
                  {'Victorian Cloth': False},
                  'Include a draped silk bookmark ribbon'),
        ),
        to_js=lambda v: {
            'style': ARTISAN_STYLE_TO_JS[v['style']],
            'orientation': 'flat' if v['orientation'] == 'Lying Flat' else 'upright',
            'height': v['height'],
            'thickness': v['thickness'],
            'wear': round(v['wear'] / 100.0, 4),
            'ribbon': bool(v['ribbon']),
        },
        sources=('Historical European bookbinding structures from 15th-century vellum to 20th-century cloth',),
        group_tag='books_writing',
    ))

    specs.append(ObjectSpec(
        kind='varied_book_row',
        label='Library Book Row',
        home=BOOKS_HOME,
        subgroup='Books',
        route='artisan_book/createVariedBookRow',
        factory='createVariedBookRow',
        default_preset='Study Shelf (0.90 m)',
        fields=(
            Field('width', 'Shelf Span', 'm', (0.35, 1.60), 0.90, 'Size', 2,
                  {'Short Alcove': 0.50, 'Full Library Bay': 1.35},
                  'Set the available shelf width packed with varied bound volumes'),
            Field('max_height', 'Max Book Height', 'm', (0.20, 0.42), 0.34, 'Size', 2,
                  {'Short Alcove': 0.26, 'Full Library Bay': 0.38},
                  'Cap the tallest volume height to fit the shelf clearance'),
            Field('fill', 'Shelf Fill', '%', (45.0, 100.0), 90.0, 'Form', 2,
                  {'Short Alcove': 75.0, 'Full Library Bay': 98.0},
                  'Choose what share of the shelf width is filled with books'),
            Field('disorder', 'Disorder', '%', (0.0, 85.0), 38.0, 'Pose', 3,
                  {'Short Alcove': 15.0, 'Full Library Bay': 55.0},
                  'Tilt, recess and lean individual volumes along the row'),
            Field('include_stacks', 'Horizontal Stacks', 'bool', (False, True), True, 'Detail', 3,
                  {'Short Alcove': False},
                  'Interleave low horizontal stacks among the upright volumes'),
        ),
        to_js=lambda v: {
            'width': v['width'],
            'maxHeight': v['max_height'],
            'fillRatio': round(v['fill'] / 100.0, 4),
            'disorder': round(v['disorder'] / 100.0, 4),
            'includeStacks': bool(v['include_stacks']),
        },
        allow_joinery=(
            ('endband', 'spine'),
            ('boardFront', 'leatherHinge'), ('boardBack', 'leatherHinge'),
            ('boardFront', 'clasp'), ('boardBack', 'clasp'),
            ('boardFront', 'ribbon'), ('boardBack', 'ribbon'),
            ('textblock', 'ribbon'),
        ),
        skip_interpenetration=True,
        sources=('Historical library shelf proportions and mixed octavo/quarto/folio groupings',),
        group_tag='books_writing',
    ))

    specs.append(ObjectSpec(
        kind='varied_book_stack',
        label='Stacked Artisan Books',
        home=BOOKS_HOME,
        subgroup='Books',
        route='artisan_book/createVariedBookStack',
        factory='createVariedBookStack',
        default_preset='Four-Volume Pile',
        fields=(
            Field('count', 'Volumes', 'count', (2, 7), 4, 'Size', 2,
                  {'Reading Pair': 2, 'Scholar Pile': 6},
                  'Set the number of flat stacked bound volumes'),
            Field('top_open', 'Top Volume Open', 'bool', (False, True), False, 'Pose', 2,
                  {'Reading Pair': True},
                  'Leave the topmost volume open with fanned pages'),
            Field('ribbon', 'Silk Ribbon', 'bool', (False, True), True, 'Detail', 3,
                  {'Scholar Pile': False},
                  'Include a silk bookmark ribbon draped over the stack'),
        ),
        to_js=lambda v: {
            'count': int(v['count']),
            'topOpen': bool(v['top_open']),
            'ribbon': bool(v['ribbon']),
        },
        allow_joinery=(
            ('endband', 'spine'),
            ('boardFront', 'leatherHinge'), ('boardBack', 'leatherHinge'),
            ('boardFront', 'clasp'), ('boardBack', 'clasp'),
            ('boardFront', 'ribbon'), ('boardBack', 'ribbon'),
            ('textblock', 'ribbon'),
        ),
        sources=('Mixed antique bound volumes stacked for desk and side-table reading',),
        group_tag='books_writing',
    ))

    specs.append(ObjectSpec(
        kind='book_stack',
        label='Compact Book Stack',
        home=BOOKS_HOME,
        subgroup='Books',
        route='prop/createBookStack',
        factory='createBookStack',
        default_preset='Three-Book Stack',
        fields=(
            Field('count', 'Books', 'count', (1, 7), 3, 'Size', 2,
                  {'Single Tome': 1, 'Tall Stack': 6},
                  'Stack this many cloth- and leather-bound books'),
        ),
        to_js=lambda v: {'count': int(v['count'])},
        sources=('Standard octavo study book stack proportions',),
        group_tag='books_writing',
    ))

    specs.append(ObjectSpec(
        kind='book_row',
        label='Compact Book Row',
        home=BOOKS_HOME,
        subgroup='Books',
        route='prop/createBookRow',
        factory='createBookRow',
        default_preset='Seven-Book Run',
        fields=(
            Field('count', 'Books', 'count', (2, 16), 7, 'Size', 2,
                  {'Desk Trio': 3, 'Full Shelf Run': 14},
                  'Set the number of upright volumes standing shoulder to shoulder'),
            Field('max_height', 'Max Height', 'm', (0.18, 0.36), 0.27, 'Size', 2,
                  {'Desk Trio': 0.22, 'Full Shelf Run': 0.32},
                  'Cap the tallest volume height in the row'),
        ),
        to_js=lambda v: {'count': int(v['count']), 'maxHeight': v['max_height']},
        sources=('Standard upright book-row shelf dimensions',),
        group_tag='books_writing',
    ))

    specs.append(ObjectSpec(
        kind='manuscript_folio',
        label='Open Manuscript Folio',
        home=BOOKS_HOME,
        subgroup='Written Media',
        route='prop/createManuscriptFolio',
        factory='createManuscriptFolio',
        default_preset='Half-Inked Spread',
        fields=(
            Field('ink', 'Written Ink', '%', (0.0, 100.0), 50.0, 'State', 2,
                  {'Blank Leaf': 0.0, 'Turning Page': 100.0},
                  'Advance the ruled ink lines written across the open manuscript leaf'),
            Field('page_turn', 'Page Turn', '%', (0.0, 85.0), 0.0, 'Pose', 2,
                  {'Turning Page': 48.0},
                  'Curl and lift a conical turning parchment leaf across the folio'),
        ),
        to_js=lambda v: {},
        api_calls=lambda v: [
            ('setInk', round(v['ink'] / 100.0 * 7.0, 4)),
            ('setPageTurn', round(v['page_turn'] / 100.0, 4)),
        ],
        allow_open=('leafSheet',),
        sources=('Open leather-bound folio with ruled rag leaves and conical page curl (Hong, Card & Chen 2006)',),
        group_tag='books_writing',
    ))

    specs.append(ObjectSpec(
        kind='codex',
        label='Historical Codex',
        home=BOOKS_HOME,
        subgroup='Written Media',
        route='written/createCodex',
        factory='createCodex',
        default_preset='Printed Folio (1623)',
        fields=(
            Field('edition', 'Format & Era', 'choice', CODEX_VARIANTS, 'Printed Folio (1623)', 'Form', 2,
                  {'Book of Hours Open': 'Book of Hours (1410)', 'Paperback Open': 'B-Format Paperback'},
                  'Choose among ten historically measured codex, folio, octavo and paperback formats'),
            Field('open', 'Open Angle', 'rad', (0.0, 2.95), 0.0, 'Pose', 2,
                  {'Book of Hours Open': 2.45, 'Paperback Open': 2.20},
                  'Open the front board and leaves from closed to flat spread'),
        ),
        to_js=lambda v: {
            'variant': CODEX_TO_JS[v['edition']],
            'open': round(v['open'], 5),
        },
        allow_open=('edges', 'spineMarks', 'coverMarks', 'turningLeaf', '0', '1', '2', '3'),
        allow_joinery=(('block', 'turningLeaf'), ('casing', 'turningLeaf'), ('block', 'print'), ('casing', 'print')),
        sources=('Historical Western book formats from 8th-century monumental codices to modern B-format paperbacks',),
        group_tag='books_writing',
    ))

    specs.append(ObjectSpec(
        kind='coil_notebook',
        label='Wire-Coil Notebook',
        home=BOOKS_HOME,
        subgroup='Written Media',
        route='written/createCoilNotebook',
        factory='createCoilNotebook',
        default_preset='Closed Spiral Pad',
        fields=(
            Field('open', 'Open Angle', 'rad', (0.0, 3.05), 0.0, 'Pose', 2,
                  {'Half Open': 1.45, 'Laid Flat': 2.95},
                  'Swing the cover open around the twin-wire spiral spine'),
        ),
        to_js=lambda v: {'open': round(v['open'], 5)},
        allow_open=('0',),
        sources=('Standard A4 twin-wire spiral notebook proportions',),
        group_tag='books_writing',
    ))

    specs.append(ObjectSpec(
        kind='sheaf',
        label='Paper Sheaf & Legal Pad',
        home=BOOKS_HOME,
        subgroup='Written Media',
        route='written/createSheaf',
        factory='createSheaf',
        default_preset='Ruled Legal Pad',
        fields=(
            Field('kind', 'Paper Type', 'choice', ('Ruled Legal Pad', 'Manuscript Sheets'), 'Ruled Legal Pad', 'Form', 2,
                  {'Loose Manuscript': 'Manuscript Sheets'},
                  'Switch between a gummed yellow legal pad and loose manuscript sheets'),
            Field('page_turn', 'Lifted Sheet', '%', (0.0, 100.0), 0.0, 'Pose', 2,
                  {'Turned Legal Pad': 55.0, 'Loose Manuscript': 55.0},
                  'Lift and turn the topmost sheet back from the sheaf'),
        ),
        to_js=lambda v: {
            'variant': 'book.manuscript_sheets' if v['kind'] == 'Manuscript Sheets' else 'book.legal_pad',
        },
        api_calls=lambda v: [('setPageTurn', round(v['page_turn'] / 100.0, 4))],
        allow_open=('0', 'turningLeaf'),
        allow_joinery=(('turned', 'turningLeaf'),),
        sources=('Standard legal pad and loose archival manuscript sheaf proportions',),
        group_tag='books_writing',
    ))

    specs.append(ObjectSpec(
        kind='scroll',
        label='Rolled Scroll',
        home=BOOKS_HOME,
        subgroup='Written Media',
        route='written/createScroll',
        factory='createScroll',
        default_preset='Papyrus Roll',
        fields=(
            Field('kind', 'Material', 'choice', ('Papyrus Roll', 'Parchment Scroll'), 'Papyrus Roll', 'Form', 2,
                  {'Unrolled Papyrus': 'Papyrus Roll', 'Open Parchment': 'Parchment Scroll'},
                  'Switch between an Egyptian papyrus volumen and a medieval parchment scroll'),
            Field('span', 'Unrolled Span', 'm', (0.0, 0.36), 0.0, 'Pose', 2,
                  {'Unrolled Papyrus': 0.24, 'Open Parchment': 0.28},
                  'Unroll the written column between the twin rollers'),
        ),
        to_js=lambda v: {
            'variant': 'book.parchment_scroll' if v['kind'] == 'Parchment Scroll' else 'book.papyrus_roll',
            'span': v['span'],
        },
        allow_open=('0',),
        sources=('Ancient papyrus roll and medieval parchment scroll dimensions',),
        group_tag='books_writing',
    ))

    specs.append(ObjectSpec(
        kind='newspaper',
        label='Broadsheet Newspaper',
        home=BOOKS_HOME,
        subgroup='Written Media',
        route='written/createNewspaper',
        factory='createNewspaper',
        default_preset='Folded Broadsheet',
        fields=(
            Field('unfold', 'Unfold', '%', (0.0, 100.0), 0.0, 'Pose', 2,
                  {'Half Unfolded': 45.0, 'Open Spread': 100.0},
                  'Unfold the broadsheet from folded delivery state to open reading spread'),
        ),
        to_js=lambda v: {'unfold': round(v['unfold'] / 100.0, 4)},
        allow_open=('0', '1'),
        sources=('Classic European and American folded broadsheet newspaper dimensions',),
        group_tag='books_writing',
    ))

    specs.append(ObjectSpec(
        kind='inscribed_clay',
        label='Inscribed Clay Tablet',
        home=BOOKS_HOME,
        subgroup='Written Media',
        route='written/createInscribedClay',
        factory='createInscribedClay',
        default_preset='Cuneiform Letter',
        fields=(
            Field('kind', 'Tablet Format', 'choice', ('Cuneiform Letter', 'Large Ledger Tablet'), 'Cuneiform Letter', 'Form', 2,
                  {'Large Ledger Tablet': 'Large Ledger Tablet'},
                  'Switch between a palm-sized Mesopotamian clay letter and a large ledger tablet'),
        ),
        to_js=lambda v: {
            'variant': 'book.clay_tablet_large' if v['kind'] == 'Large Ledger Tablet' else 'book.clay_letter',
        },
        allow_open=('0',),
        sources=('Mesopotamian cuneiform clay letter and administrative ledger tablet proportions',),
        group_tag='books_writing',
    ))

    specs.append(ObjectSpec(
        kind='wax_tablets',
        label='Hinged Wax Tablets',
        home=BOOKS_HOME,
        subgroup='Written Media',
        route='written/createWaxTablets',
        factory='createWaxTablets',
        default_preset='Closed Diptych',
        fields=(
            Field('open', 'Open Angle', 'rad', (0.0, 2.95), 0.0, 'Pose', 2,
                  {'Half Open': 1.35, 'Open Diptych': 2.75},
                  'Open the hinged wooden wax-filled writing diptych'),
        ),
        to_js=lambda v: {'open': round(v['open'], 5)},
        sources=('Roman and medieval hinged wooden wax writing tablet diptych proportions',),
        group_tag='books_writing',
    ))

    specs.append(ObjectSpec(
        kind='index_card_box',
        label='Index Card File Box',
        home=BOOKS_HOME,
        subgroup='Written Media',
        route='written/createIndexCardBox',
        factory='createIndexCardBox',
        default_preset='Closed Oak File',
        fields=(
            Field('lid', 'Lid Angle', 'rad', (0.0, 1.85), 0.0, 'Pose', 2,
                  {'Ajar File': 0.75, 'Open Browsing': 1.55},
                  'Lift the hinged wooden lid of the catalogue card box'),
            Field('browse', 'Selected Card', 'count', (-1, 14), -1, 'Pose', 2,
                  {'Ajar File': -1, 'Open Browsing': 5},
                  'Raise a single tabbed index card up out of the file deck (-1 keeps all cards seated)'),
        ),
        to_js=lambda v: {
            'lid': round(v['lid'], 5),
            'browse': int(v['browse']),
        },
        sources=('Standard 3 × 5 inch library oak index-card file box proportions',),
        group_tag='books_writing',
    ))

    specs.append(ObjectSpec(
        kind='writing_instrument',
        label='Writing Instrument',
        home=BOOKS_HOME,
        subgroup='Writing Tools',
        route='writing/createWritingInstrument',
        factory='createWritingInstrument',
        default_preset='Dip Pen',
        fields=(
            Field('tool', 'Instrument Type', 'choice', WRITING_TOOLS, 'Dip Pen', 'Form', 2,
                  {'Goose Quill': 'Goose Quill', 'Cedar Pencil': 'Cedar Pencil'},
                  'Choose among eight historical and modern writing implements'),
        ),
        to_js=lambda v: {'variant': WRITING_TO_JS[v['tool']]},
        sources=('Historical writing implements from Roman bronze styli and quills to modern pens',),
        group_tag='books_writing',
    ))

    specs.append(ObjectSpec(
        kind='inkwell',
        label='Glass Inkwell',
        home=BOOKS_HOME,
        subgroup='Writing Tools',
        route='writing/createInkwell',
        factory='createInkwell',
        default_preset='Three-Quarter Full',
        fields=(
            Field('fill', 'Ink Level', '%', (10.0, 95.0), 70.0, 'Content', 2,
                  {'Nearly Empty': 15.0, 'Freshly Filled': 90.0},
                  'Adjust the iron-gall ink level inside the faceted glass bottle'),
        ),
        to_js=lambda v: {'fill': round(v['fill'] / 100.0, 4)},
        sources=('19th-century square-shouldered brass-collared glass desk inkwell proportions',),
        group_tag='books_writing',
    ))

    specs.append(ObjectSpec(
        kind='wax_seal_kit',
        label='Wax Seal & Letter Kit',
        home=BOOKS_HOME,
        subgroup='Writing Tools',
        route='gothic_study/createWaxSealKit',
        factory='createWaxSealKit',
        default_preset='Scarlet Signet',
        fields=(
            Field('wax', 'Sealing Wax', 'choice', SEAL_WAXES, 'Scarlet Sealing Wax', 'Finish', 2,
                  {'Royal Gold': 'Royal Gold', 'Black Mourning': 'Black Mourning'},
                  'Choose the pigment for the sealing-wax stick and stamped letter seal'),
        ),
        to_js=lambda v: {'waxColor': SEAL_WAX_TO_HEX[v['wax']]},
        sources=('19th-century brass signet stamp, sealing-wax stick and folded parchment letter',),
        group_tag='books_writing',
    ))

    # C10/C11: Enrich all 17 books, written media and writing instruments with >= 3 visually distinct presets.
    c10_map = {
        'artisan_book': (
            'Raised-Band Leather, Upright',
            {'Medieval Vellum Flat': 'Aged Vellum Folio, Lying Flat', 'Victorian Cloth': 'Emerald Cloth Volume, Upright'},
            {
                'Aged Vellum Folio, Lying Flat': {'finish': M('linen'), 'main_colour': COL_CREAM, 'second_colour': COL_GOLD},
                'Emerald Cloth Volume, Upright': {'finish': M('bookOlive'), 'main_colour': COL_FOREST, 'second_colour': COL_GOLD},
            },
        ),
        'varied_book_row': (
            'Mixed Leather Row (0.90 m)',
            {'Short Alcove': 'Short Tidy Row, Deep Navy Tone', 'Full Library Bay': 'Long Wide Row, Oxblood & Gold'},
            {
                'Short Tidy Row, Deep Navy Tone': {'finish': M('bookSlate'), 'main_colour': COL_NAVY, 'second_colour': COL_GOLD},
                'Long Wide Row, Oxblood & Gold': {'finish': M('bookOxblood'), 'main_colour': COL_OXBLOOD, 'second_colour': COL_GOLD},
            },
        ),
        'varied_book_stack': (
            'Four-Volume Leather Stack',
            {'Reading Pair': 'Two Volumes, Top Open, Cream', 'Scholar Pile': 'Six-Volume Deep Slate Stack'},
            {
                'Two Volumes, Top Open, Cream': {'second_colour': COL_CREAM},
                'Six-Volume Deep Slate Stack': {'finish': M('bookSlate'), 'main_colour': COL_SLATE},
            },
        ),
        'book_stack': (
            'Three-Book Mixed Stack',
            {'Single Tome': 'Single Oxblood Leather Tome', 'Tall Stack': 'Six-Book Forest & Gold Stack'},
            {
                'Single Oxblood Leather Tome': {'finish': M('bookOxblood'), 'main_colour': COL_OXBLOOD, 'second_colour': COL_GOLD},
                'Six-Book Forest & Gold Stack': {'finish': M('bookOlive'), 'main_colour': COL_FOREST, 'second_colour': COL_OCHRE},
            },
        ),
        'book_row': (
            'Seven-Book Upright Row',
            {'Desk Trio': 'Three-Book Crimson Leather Row', 'Full Shelf Run': 'Fourteen-Book Slate Buckram Row'},
            {
                'Three-Book Crimson Leather Row': {'finish': M('bookOxblood'), 'main_colour': COL_CRIMSON},
                'Fourteen-Book Slate Buckram Row': {'finish': M('bookSlate'), 'main_colour': COL_SLATE},
            },
        ),
        'manuscript_folio': (
            'Open Folio, Half-Inked Leaf',
            {'Blank Leaf': 'Oxblood Binding, Blank Ivory Leaf', 'Turning Page': 'Dark Walnut Cover, Turning Leaf'},
            {
                'Oxblood Binding, Blank Ivory Leaf': {'finish': M('bookOxblood'), 'second_colour': COL_IVORY},
                'Dark Walnut Cover, Turning Leaf': {'finish': M('leather'), 'main_colour': COL_WALNUT, 'second_colour': COL_GOLD},
            },
        ),
        'codex': (
            'Printed Folio (1623), Closed',
            {'Book of Hours Open': 'Crimson Book of Hours, Open', 'Paperback Open': 'Slate-Blue Paperback, Open'},
            {
                'Crimson Book of Hours, Open': {'finish': M('bookOxblood'), 'main_colour': COL_OXBLOOD, 'second_colour': COL_GOLD},
                'Slate-Blue Paperback, Open': {'finish': M('bookSlate'), 'main_colour': COL_SLATE},
            },
        ),
        'coil_notebook': (
            'Closed Spiral Notebook',
            {'Half Open': 'Crimson Cover, Half Open', 'Laid Flat': 'Forest Green Cover, Laid Flat'},
            {
                'Crimson Cover, Half Open': {'finish': M('bookOxblood'), 'main_colour': COL_CRIMSON, 'second_colour': COL_GOLD},
                'Forest Green Cover, Laid Flat': {'finish': M('bookOlive'), 'main_colour': COL_FOREST},
            },
        ),
        'sheaf': (
            'Yellow Ruled Legal Pad',
            {'Loose Manuscript': 'Ivory Loose Manuscript, Turned', 'Turned Legal Pad': 'Cream Legal Pad, Lifted Sheet'},
            {
                'Ivory Loose Manuscript, Turned': {'main_colour': COL_IVORY, 'second_colour': COL_WALNUT},
                'Cream Legal Pad, Lifted Sheet': {'main_colour': COL_CREAM, 'second_colour': COL_OXBLOOD},
            },
        ),
        'scroll': (
            'Rolled Papyrus Scroll',
            {'Unrolled Papyrus': 'Unrolled Papyrus, Mahogany Rods', 'Open Parchment': 'Open Ivory Parchment, Gold Knobs'},
            {
                'Unrolled Papyrus, Mahogany Rods': {'finish': M('mahogany'), 'second_colour': COL_SAND},
                'Open Ivory Parchment, Gold Knobs': {'finish': M('walnut'), 'main_colour': COL_GOLD, 'second_colour': COL_IVORY},
            },
        ),
        'newspaper': (
            'Folded Broadsheet Newspaper',
            {'Half Unfolded': 'Warm Aged Newsprint, Half Open', 'Open Spread': 'Pale Crisp Newsprint, Full Spread'},
            {
                'Warm Aged Newsprint, Half Open': {'main_colour': COL_SAND},
                'Pale Crisp Newsprint, Full Spread': {'main_colour': COL_IVORY},
            },
        ),
        'inscribed_clay': (
            'Terracotta Cuneiform Letter',
            {'Large Ledger Tablet': 'Pale Sandstone Ledger Tablet'},
            {
                'Pale Sandstone Ledger Tablet': {'kind': 'Large Ledger Tablet', 'finish': M('sandstone'), 'main_colour': COL_SAND},
                'Dark Slate Inscribed Tablet': {'kind': 'Large Ledger Tablet', 'finish': M('slate'), 'main_colour': COL_SLATE},
            },
        ),
        'wax_tablets': (
            'Closed Oak Wax Diptych',
            {'Half Open': 'Dark Walnut & Crimson Wax, Half', 'Open Diptych': 'Mahogany & Beeswax Diptych, Open'},
            {
                'Dark Walnut & Crimson Wax, Half': {'finish': M('walnut'), 'second_colour': COL_OXBLOOD},
                'Mahogany & Beeswax Diptych, Open': {'finish': M('mahogany'), 'second_colour': COL_AMBER},
            },
        ),
        'index_card_box': (
            'Closed Oak Card File Box',
            {'Ajar File': 'Dark Walnut File Box, Lid Ajar', 'Open Browsing': 'Mahogany & Brass Box, Open Card'},
            {
                'Dark Walnut File Box, Lid Ajar': {'finish': M('walnut'), 'second_colour': COL_GOLD},
                'Mahogany & Brass Box, Open Card': {'finish': M('mahogany'), 'second_colour': COL_CREAM},
            },
        ),
        'writing_instrument': (
            'Wood & Brass Dip Pen',
            {'Goose Quill': 'Ivory Goose Quill, Gold Band', 'Cedar Pencil': 'Forest Lacquered Cedar Pencil'},
            {
                'Ivory Goose Quill, Gold Band': {'main_colour': COL_IVORY, 'second_colour': COL_GOLD},
                'Forest Lacquered Cedar Pencil': {'main_colour': COL_FOREST, 'second_colour': COL_GOLD},
            },
        ),
        'inkwell': (
            'Clear Glass & Brass, 70% Ink',
            {'Nearly Empty': 'Amber Glass & Bronze, Low Ink', 'Freshly Filled': 'Cobalt Glass & Silver, Full Ink'},
            {
                'Amber Glass & Bronze, Low Ink': {'finish': M('bronzeDark'), 'second_colour': COL_AMBER},
                'Cobalt Glass & Silver, Full Ink': {'finish': M('silver'), 'second_colour': COL_COBALT},
            },
        ),
        'wax_seal_kit': (
            'Brass Stamp & Scarlet Wax',
            {'Royal Gold': 'Antique Silver & Royal Gold Wax', 'Black Mourning': 'Dark Bronze & Black Wax'},
            {
                'Antique Silver & Royal Gold Wax': {'finish': M('silver')},
                'Dark Bronze & Black Wax': {'finish': M('bronzeDark')},
            },
        ),
    }

    def _pal(kind):
        if kind == 'inscribed_clay':
            return FINISH_STONE
        if kind in ('inkwell', 'wax_seal_kit', 'writing_instrument'):
            return FINISH_METAL
        if kind in ('wax_tablets', 'index_card_box', 'scroll'):
            return FINISH_WOOD
        return FINISH_FABRIC

    return [
        enrich_spec(
            s, Field,
            palette=_pal(s.kind),
            default_preset=c10_map[s.kind][0],
            rename_existing=c10_map[s.kind][1],
            presets_map=c10_map[s.kind][2],
        )
        for s in specs
    ]
