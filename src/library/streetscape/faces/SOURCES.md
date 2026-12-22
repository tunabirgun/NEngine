# Lettering sources

The modules in this folder hold outlines derived from fonts under the SIL Open Font License 1.1 and stay under that licence; the texts are in `licences/`. The keys describe the style. They are not the names of the fonts, so no Reserved Font Name is used.

| Key | Derived from | Upstream |
| :-- | :-- | :-- |
| `blackletter` | Grenze Gotisch SemiBold | <https://github.com/googlefonts/Grenze-Gotisch> |
| `casual` | Caveat Brush | <https://github.com/googlefonts/caveat> |
| `condensed` | League Gothic | <https://github.com/googlefonts/league-gothic> |
| `fatserif` | Corben Bold | <https://github.com/librefonts/corben> |
| `geometric` | Jost SemiBold | <https://github.com/googlefonts/Jost> |
| `grotesque` | Archivo Black | <https://github.com/googlefonts/ArchivoBlack> |
| `hand` | Mansalva | <https://github.com/googlefonts/mansalva> |
| `italic` | Kanit Black Italic | <https://github.com/googlefonts/kanit> |
| `plate` | Barlow Semi Condensed SemiBold | <https://github.com/googlefonts/barlow> |
| `roman` | Marcellus | <https://github.com/googlefonts/marcellus> |
| `script` | Merienda ExtraBold | <https://github.com/googlefonts/merienda> |
| `slab` | Bevan | <https://github.com/googlefonts/BevanFont> |
| `slabnarrow` | Rokkitt ExtraBold | <https://github.com/Fonthausen/RokkittFont> |
| `stencil` | Saira Stencil One | <https://github.com/googlefonts/Saira> |

Letters that a font lacks are composed from its own base letter and accent. To add a face, extend the table in `scripts/extract_faces.py`, run it and add the licence text here, or pass the data to `registerFace()`.
