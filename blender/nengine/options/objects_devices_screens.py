# SPDX-License-Identifier: GPL-3.0-or-later
"""Option tables, measured limits and sourced presets for all 10 devices, screens, typewriters and watches."""
from .finishes import (
    COL_AMBER, COL_CHARCOAL, COL_COBALT, COL_CREAM, COL_CRIMSON, COL_FOREST,
    COL_GOLD, COL_IVORY, COL_MAHOGANY, COL_NAVY, COL_OXBLOOD, COL_PEWTER,
    COL_SAGE, COL_SAND, COL_SLATE, COL_WALNUT,
    FINISH_METAL, FINISH_PAINTED, M, enrich_spec,
)
from .objects import ObjectSpec

DEVICES_HOME = 'Props/Phones and screens'
CLOCKS_HOME = 'Props/Clocks and machines'

CONTENT_CHOICES = ('Text', 'Picture', 'Waveform', 'List', 'Message', 'Blank')
CONTENT_TO_JS = {
    'Text': 'text',
    'Picture': 'picture',
    'Waveform': 'wave',
    'List': 'list',
    'Message': 'message',
    'Blank': 'blank',
}

KEYBOARD_VARIANTS = (
    'Terminal Keyboard (1978)',
    'Home Computer (1982)',
    'Office Keyboard (1987)',
    'Low-Profile Keyboard (2015)',
)
KEYBOARD_TO_JS = {
    'Terminal Keyboard (1978)': 'terminal_keyboard_1978',
    'Home Computer (1982)': 'home_computer_1982',
    'Office Keyboard (1987)': 'office_keyboard_1987',
    'Low-Profile Keyboard (2015)': 'low_profile_keyboard_2015',
}

HANDHELD_VARIANTS = (
    'Keypad Phone (2000)',
    'Touch Phone (2007)',
    'Slab Smartphone (2024)',
    'Early Tablet (2010)',
    'Modern Tablet (2025)',
)
HANDHELD_TO_JS = {
    'Keypad Phone (2000)': 'keypad_phone_2000',
    'Touch Phone (2007)': 'touch_phone_2007',
    'Slab Smartphone (2024)': 'slab_phone_2024',
    'Early Tablet (2010)': 'tablet_2010',
    'Modern Tablet (2025)': 'tablet_2025',
}

DISPLAY_VARIANTS = (
    'Column Television (1949)',
    'Bakelite Television (1950)',
    'Console Television (1955)',
    'Laboratory Oscilloscope (1960)',
    'Transistor Portable (1960)',
    'Video Terminal (1978)',
    'Portable CRT (1980)',
    'Composite Monitor (1984)',
    'Tube Television (1996)',
    'CRT Monitor (1999)',
    'Plasma Display (2008)',
    'LCD Monitor (2010)',
    'Thin Flat Panel (2024)',
)
DISPLAY_TO_JS = {
    'Column Television (1949)': 'screen.column_1949',
    'Bakelite Television (1950)': 'screen.bakelite_1950',
    'Console Television (1955)': 'screen.console_1955',
    'Laboratory Oscilloscope (1960)': 'screen.oscilloscope_1960',
    'Transistor Portable (1960)': 'screen.transistor_portable_1960',
    'Video Terminal (1978)': 'screen.video_terminal_1978',
    'Portable CRT (1980)': 'screen.portable_1980',
    'Composite Monitor (1984)': 'screen.composite_monitor_1984',
    'Tube Television (1996)': 'screen.tube_television_1996',
    'CRT Monitor (1999)': 'screen.tube_monitor_1999',
    'Plasma Display (2008)': 'screen.plasma_2008',
    'LCD Monitor (2010)': 'screen.lcd_monitor_2010',
    'Thin Flat Panel (2024)': 'screen.thin_panel_2024',
}


def build_devices_screens_specs(Field):
    """Return all 10 ObjectSpec rows for Devices, Screens, Typewriters and Pocket Watch."""
    specs = []

    specs.append(ObjectSpec(
        kind='keyboard',
        label='Computer Keyboard',
        home=DEVICES_HOME,
        subgroup='Computing & Phones',
        route='devices/createKeyboard',
        factory='createKeyboard',
        default_preset='Office Keyboard (1987)',
        fields=(
            Field('model', 'Era Model', 'choice', KEYBOARD_VARIANTS, 'Office Keyboard (1987)', 'Form', 2,
                  {'1978 Terminal': 'Terminal Keyboard (1978)', '2015 Low-Profile': 'Low-Profile Keyboard (2015)'},
                  'Choose among four historical computer and terminal keyboard layouts'),
        ),
        to_js=lambda v: {'variant': KEYBOARD_TO_JS[v['model']]},
        sources=('Historical keyboard layouts from 1978 VT100 terminal to 2015 low-profile desktop',),
        group_tag='devices_screens',
    ))

    specs.append(ObjectSpec(
        kind='laptop',
        label='Laptop Computer',
        home=DEVICES_HOME,
        subgroup='Computing & Phones',
        route='devices/createLaptop',
        factory='createLaptop',
        default_preset='Modern Clamshell (2025)',
        fields=(
            Field('model', 'Era Model', 'choice', ('Early Clamshell (1991)', 'Modern Clamshell (2025)'),
                  'Modern Clamshell (2025)', 'Form', 2,
                  {'1991 Clamshell Open': 'Early Clamshell (1991)', 'Closed Sleep': 'Modern Clamshell (2025)'},
                  'Switch between a thick 1991 trackball laptop and a slim 2025 aluminium laptop'),
            Field('open', 'Lid Angle', 'rad', (0.0, 2.25), 1.85, 'Pose', 2,
                  {'1991 Clamshell Open': 1.75, 'Closed Sleep': 0.0},
                  'Open or close the hinged display lid'),
            Field('content', 'Screen Content', 'choice', CONTENT_CHOICES, 'Text', 'Display', 2,
                  {'1991 Clamshell Open': 'List', 'Closed Sleep': 'Blank'},
                  'Choose the graphic pattern displayed on the lit screen'),
        ),
        to_js=lambda v: {
            'variant': 'laptop_1991' if v['model'] == 'Early Clamshell (1991)' else 'laptop_2025',
            'open': round(v['open'], 5),
            'content': CONTENT_TO_JS[v['content']],
        },
        allow_open=('screenContent', 'screenFace'),
        allow_joinery=(('ball', 'lidShell'),),
        sources=('1991 PowerBook-class and 2025 thin aluminium clamshell laptop proportions',),
        group_tag='devices_screens',
    ))

    specs.append(ObjectSpec(
        kind='handheld',
        label='Phone & Tablet',
        home=DEVICES_HOME,
        subgroup='Computing & Phones',
        route='devices/createHandheld',
        factory='createHandheld',
        default_preset='Slab Smartphone (2024)',
        fields=(
            Field('model', 'Device Model', 'choice', HANDHELD_VARIANTS, 'Slab Smartphone (2024)', 'Form', 2,
                  {'Keypad Phone (2000)': 'Keypad Phone (2000)', 'Modern Tablet (2025)': 'Modern Tablet (2025)'},
                  'Choose among five handheld mobile phones and tablets from 2000 to 2025'),
            Field('content', 'Screen Content', 'choice', CONTENT_CHOICES, 'List', 'Display', 2,
                  {'Keypad Phone (2000)': 'Message', 'Modern Tablet (2025)': 'Text'},
                  'Choose the pattern shown on the handheld display'),
        ),
        to_js=lambda v: {
            'variant': HANDHELD_TO_JS[v['model']],
            'content': CONTENT_TO_JS[v['content']],
        },
        allow_open=('screenContent', 'screenFace'),
        sources=('Mobile handset and tablet form factors from 2000 keypad phone to 2025 tablet',),
        group_tag='devices_screens',
    ))

    specs.append(ObjectSpec(
        kind='desk_telephone',
        label='Desk Telephone',
        home=DEVICES_HOME,
        subgroup='Computing & Phones',
        route='devices/createDeskTelephone',
        factory='createDeskTelephone',
        default_preset='Rotary Bakelite (1937)',
        fields=(
            Field('model', 'Telephone Era', 'choice', ('Rotary Bakelite (1937)', 'Push-Button (1975)'),
                  'Rotary Bakelite (1937)', 'Form', 2,
                  {'Push-Button (1975)': 'Push-Button (1975)'},
                  'Switch between a 1937 rotary bakelite desk phone and a 1975 push-button phone'),
        ),
        to_js=lambda v: {
            'variant': 'push_button_telephone_1975' if v['model'] == 'Push-Button (1975)' else 'dial_telephone_1937',
        },
        allow_open=('cord',),
        sources=('1937 Bell 302 rotary desk telephone and 1975 Touch-Tone push-button desk set',),
        group_tag='devices_screens',
    ))

    specs.append(ObjectSpec(
        kind='mouse',
        label='Computer Mouse',
        home=DEVICES_HOME,
        subgroup='Computing & Phones',
        route='devices/createMouse',
        factory='createMouse',
        default_preset='Contour Mouse (2012)',
        fields=(
            Field('model', 'Mouse Era', 'choice', ('Block Mouse (1985)', 'Contour Mouse (2012)'),
                  'Contour Mouse (2012)', 'Form', 2,
                  {'Block Mouse (1985)': 'Block Mouse (1985)'},
                  'Switch between a boxy 1985 two-button mouse and a sculpted 2012 scroll mouse'),
        ),
        to_js=lambda v: {
            'variant': 'block_mouse_1985' if v['model'] == 'Block Mouse (1985)' else 'contour_mouse_2012',
        },
        sources=('1985 rectilinear desktop computer mouse and 2012 contoured optical mouse',),
        group_tag='devices_screens',
    ))

    specs.append(ObjectSpec(
        kind='portable_typewriter',
        label='Portable Typewriter (1935)',
        home=DEVICES_HOME,
        subgroup='Typewriters & Clocks',
        route='devices/createPortableTypewriter',
        factory='createPortableTypewriter',
        default_preset='Fresh Sheet',
        fields=(
            Field('typed', 'Typed Characters', 'count', (0, 220), 0, 'State', 2,
                  {'Mid-Line Draft': 42, 'Full Page': 180},
                  'Advance the carriage, line feed and typed ink lines across the sheet'),
        ),
        to_js=lambda v: {'typed': int(v['typed'])},
        allow_open=('typedInk',),
        sources=('1935 mechanical four-bank portable typewriter dimensions and carriage travel',),
        group_tag='devices_screens',
    ))

    specs.append(ObjectSpec(
        kind='typewriter',
        label='Desk Typewriter',
        home=DEVICES_HOME,
        subgroup='Typewriters & Clocks',
        route='prop/createTypewriter',
        factory='createTypewriter',
        default_preset='Carriage Centred',
        fields=(
            Field('carriage', 'Carriage Position', '%', (0.0, 100.0), 50.0, 'Pose', 2,
                  {'Line Start': 0.0, 'Line End': 100.0},
                  'Slide the platen carriage across from left margin to right margin'),
        ),
        to_js=lambda v: {},
        api_calls=lambda v: [('setCarriage', round(v['carriage'] / 100.0, 4))],
        sources=('Mid-20th century cast-frame desktop mechanical typewriter proportions',),
        group_tag='devices_screens',
    ))

    specs.append(ObjectSpec(
        kind='display',
        label='Television & Monitor',
        home=DEVICES_HOME,
        subgroup='Screens & Monitors',
        route='screens/createDisplay',
        factory='createDisplay',
        default_preset='Video Terminal (1978)',
        fields=(
            Field('model', 'Display Model', 'choice', DISPLAY_VARIANTS, 'Video Terminal (1978)', 'Form', 2,
                  {'1960 Oscilloscope': 'Laboratory Oscilloscope (1960)', '2024 Flat Panel': 'Thin Flat Panel (2024)'},
                  'Choose among thirteen televisions, CRT terminals, oscilloscopes and flat panels'),
            Field('content', 'Screen Content', 'choice', CONTENT_CHOICES, 'Text', 'Display', 2,
                  {'1960 Oscilloscope': 'Waveform', '2024 Flat Panel': 'Picture'},
                  'Select the illuminated display content mode'),
            Field('power', 'Power On', 'bool', (False, True), True, 'Display', 3,
                  {},
                  'Switch the screen illumination on or off'),
        ),
        to_js=lambda v: {
            'variant': DISPLAY_TO_JS[v['model']],
            'content': CONTENT_TO_JS[v['content']],
        },
        api_calls=lambda v: [('setPower', bool(v['power']))],
        allow_open=('screenContent', 'screenFace'),
        sources=('Historical television, oscilloscope, CRT monitor and flat-panel display specifications (1949–2024)',),
        group_tag='devices_screens',
    ))

    specs.append(ObjectSpec(
        kind='projection_screen',
        label='Projection Screen',
        home=DEVICES_HOME,
        subgroup='Screens & Monitors',
        route='screens/createProjectionScreen',
        factory='createProjectionScreen',
        default_preset='Home Tripod (1955)',
        fields=(
            Field('model', 'Screen Type', 'choice', ('Home Tripod (1955)', 'CinemaScope Wide'),
                  'Home Tripod (1955)', 'Form', 2,
                  {'CinemaScope Wide': 'CinemaScope Wide', 'Blank Tripod Screen': 'Home Tripod (1955)'},
                  'Switch between a 1955 folding tripod screen and a wide cinema projection screen'),
            Field('content', 'Projected Image', 'choice', CONTENT_CHOICES, 'Picture', 'Display', 2,
                  {'CinemaScope Wide': 'Picture', 'Blank Tripod Screen': 'Text'},
                  'Choose the projected graphic pattern on the screen'),
            Field('power', 'Projector On', 'bool', (False, True), True, 'Display', 3,
                  {'Blank Tripod Screen': False},
                  'Switch the projected illumination on or off'),
        ),
        to_js=lambda v: {
            'variant': 'screen.cinema_scope' if v['model'] == 'CinemaScope Wide' else 'screen.home_projection_1955',
            'content': CONTENT_TO_JS[v['content']],
        },
        api_calls=lambda v: [('setPower', bool(v['power']))],
        allow_open=('screenContent', 'screenFace'),
        sources=('1955 portable beaded-glass tripod screen and CinemaScope theatrical projection proportions',),
        group_tag='devices_screens',
    ))

    specs.append(ObjectSpec(
        kind='pocket_watch',
        label='Brass Pocket Watch',
        home=CLOCKS_HOME,
        subgroup='Clocks & Instruments',
        route='prop/createPocketWatch',
        factory='createPocketWatch',
        default_preset='Ten Past Ten',
        fields=(
            Field('hours', 'Dial Time (Hours)', 's', (0.0, 11.75), 10.167, 'Pose', 2,
                  {'Noon': 0.0, 'Three Fifteen': 3.25},
                  'Set the hour and minute hands on the enamel pocket-watch face'),
        ),
        to_js=lambda v: {'hours': round(v['hours'], 4)},
        sources=('19th-century open-face brass railway pocket watch proportions',),
        group_tag='devices_screens',
    ))

    # C10/C11: Enrich all 10 devices, screens, typewriters and pocket watch with >= 3 rich visual presets.
    c10_map = {
        'keyboard': (
            'Beige Office Keyboard (1987)',
            {'1978 Terminal': 'Slate Terminal Keyboard (1978)', '2015 Low-Profile': 'Brushed Silver Low-Profile (2015)'},
            {
                'Slate Terminal Keyboard (1978)': {'finish': M('ironGall'), 'main_colour': COL_SLATE, 'second_colour': COL_CREAM},
                'Brushed Silver Low-Profile (2015)': {'finish': M('stainless'), 'second_colour': COL_CHARCOAL},
            },
        ),
        'laptop': (
            'Silver Modern Clamshell (2025)',
            {'1991 Clamshell Open': 'Dark Slate 1991 Clamshell, Open', 'Closed Sleep': 'Matte Charcoal Clamshell, Closed'},
            {
                'Dark Slate 1991 Clamshell, Open': {'finish': M('plastic'), 'main_colour': COL_SLATE},
                'Matte Charcoal Clamshell, Closed': {'finish': M('castIron'), 'main_colour': COL_CHARCOAL},
            },
        ),
        'handheld': (
            'Dark Slab Smartphone (2024)',
            {'Keypad Phone (2000)': 'Navy Metallic Keypad Phone (2000)', 'Modern Tablet (2025)': 'Brushed Silver Tablet (2025)'},
            {
                'Navy Metallic Keypad Phone (2000)': {'finish': M('ironGallDeep'), 'main_colour': COL_NAVY, 'second_colour': COL_PEWTER},
                'Brushed Silver Tablet (2025)': {'finish': M('stainless'), 'second_colour': COL_CHARCOAL},
            },
        ),
        'desk_telephone': (
            'Black Bakelite Rotary (1937)',
            {'Push-Button (1975)': 'Crimson Push-Button Phone (1975)'},
            {
                'Crimson Push-Button Phone (1975)': {'model': 'Push-Button (1975)', 'finish': M('plasticGloss'), 'main_colour': COL_CRIMSON, 'second_colour': COL_CREAM},
                'Ivory & Gold Rotary Phone (1937)': {'model': 'Rotary Bakelite (1937)', 'finish': M('plasticGloss'), 'main_colour': COL_IVORY, 'second_colour': COL_GOLD},
            },
        ),
        'mouse': (
            'Dark Contour Mouse (2012)',
            {'Block Mouse (1985)': 'Warm Beige Block Mouse (1985)'},
            {
                'Warm Beige Block Mouse (1985)': {'model': 'Block Mouse (1985)', 'finish': M('plastic'), 'main_colour': COL_SAND},
                'Deep Navy Contour Mouse (2012)': {'model': 'Contour Mouse (2012)', 'finish': M('plasticGloss'), 'main_colour': COL_NAVY, 'second_colour': COL_PEWTER},
            },
        ),
        'portable_typewriter': (
            'Black Portable Typewriter, Blank',
            {'Mid-Line Draft': 'Forest Enamel Typewriter, Draft', 'Full Page': 'Crimson Enamel & Brass, Full Page'},
            {
                'Forest Enamel Typewriter, Draft': {'finish': M('plasticGloss'), 'main_colour': COL_FOREST, 'second_colour': COL_CREAM},
                'Crimson Enamel & Brass, Full Page': {'finish': M('plasticGloss'), 'main_colour': COL_OXBLOOD, 'second_colour': COL_GOLD},
            },
        ),
        'typewriter': (
            'Cast-Black Desk Typewriter, Mid',
            {'Line Start': 'Sage Enamel Typewriter, Left', 'Line End': 'Navy Enamel & Chrome, Right'},
            {
                'Sage Enamel Typewriter, Left': {'finish': M('ironGall'), 'main_colour': COL_SAGE, 'second_colour': COL_IVORY},
                'Navy Enamel & Chrome, Right': {'finish': M('plasticGloss'), 'main_colour': COL_NAVY, 'second_colour': COL_PEWTER},
            },
        ),
        'display': (
            'Beige Video Terminal (1978)',
            {'1960 Oscilloscope': 'Slate Lab Oscilloscope (1960)', '2024 Flat Panel': 'Brushed Silver Flat Panel (2024)'},
            {
                'Slate Lab Oscilloscope (1960)': {'finish': M('ironGall'), 'main_colour': COL_SLATE, 'second_colour': COL_GOLD},
                'Brushed Silver Flat Panel (2024)': {'finish': M('stainless'), 'second_colour': COL_CHARCOAL},
            },
        ),
        'projection_screen': (
            '1955 Tripod Screen, Projected',
            {'CinemaScope Wide': 'Black-Frame CinemaScope, Wide', 'Blank Tripod Screen': 'Bronze-Tripod Screen, Blank'},
            {
                'Black-Frame CinemaScope, Wide': {'finish': M('castIron'), 'second_colour': COL_OXBLOOD},
                'Bronze-Tripod Screen, Blank': {'finish': M('bronzeDark')},
            },
        ),
        'pocket_watch': (
            'Antique Brass Watch, 10:10',
            {'Noon': 'Burnished Gold Watch, 12:00', 'Three Fifteen': 'Antique Silver Watch, 3:15'},
            {
                'Burnished Gold Watch, 12:00': {'finish': M('gold'), 'second_colour': COL_CREAM},
                'Antique Silver Watch, 3:15': {'finish': M('silver'), 'second_colour': COL_NAVY},
            },
        ),
    }
    return [
        enrich_spec(
            s, Field,
            palette=FINISH_METAL if s.kind == 'pocket_watch' else FINISH_PAINTED,
            default_preset=c10_map[s.kind][0],
            rename_existing=c10_map[s.kind][1],
            presets_map=c10_map[s.kind][2],
        )
        for s in specs
    ]
