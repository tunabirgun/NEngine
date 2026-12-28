# SPDX-License-Identifier: MIT
# Translated from src/library/seating/sources.js. Do not edit.
from ...js import Obj, freeze_data, text

def VAM(title, number, record):
    """Citations behind the seating catalog: the measured objects, the makers' published sheets, and
    the weighed pieces from which unrecorded masses are estimated.
    """
    return f"Victoria and Albert Museum, {text(title)}, {text(number)} (record {text(record)})"

def MET(title, number):
    return f"The Metropolitan Museum of Art, {text(title)}, {text(number)}"

def MOMA(title, number):
    return f"The Museum of Modern Art, {text(title)}, {text(number)}"

SEATING_SOURCES = freeze_data(Obj(MET544795=MET("Folding stool, ca. 1550-1300 BCE", "12.182.49"),
    MET543868=MET("Hatnefer's chair, ca. 1491-1473 BCE", "36.3.152"),
    MET491766=MET("\"Klismos\" chair, ca. 1937 (recorded weight)", "2001.207"),
    MET460830=MET("Folding armchair (sedia a Savonarola), late 15th century with later alterations", "1975.1.2076"),
    MET56375=MET("Folding chair with two birds among flowers, 13th-14th century", "69.217"),
    MET692598=MET("Comb-back Windsor armchair, ca. 1770", "2015.501"),
    MET203749=MET("Side chair, one of a pair, ca. 1755-60", "64.101.983"), MET1866=MET("Side chair, 1840-60",
    "66.10.5"), MET312457=MET("Asesedwa (prestige stool), early to mid-19th century", "1979.206.263"),
    MET249232=MET("Couch and footstool with bone carvings and glass inlays, 1st-2nd century CE", "17.190.2076"),
    MET191949=MET("Bench (cassapanca), mid-16th century", "12.135.8"), MET471224=MET("Bench, 16th century", "38.168.1"),
    MET7386=MET("Settee, 1740-60", "25.115.1"), MET7604=MET("Couch, ca. 1837", "66.221.1"),
    VAM_O380050=VAM("Folding stool, 11th century", "696-1904", "O380050"),
    VAM_O60628=VAM("Glastonbury armchair, mid-16th century", "W.232-1923", "O60628"),
    VAM_O52933=VAM("Windsor chair, ca. 1750", "W.11-1969", "O52933"), VAM_O130047=VAM("Armchair, 1952", "W.7-1994",
    "O130047"), VAM_O114197=VAM("Club chair, model B3, 1925-26", "W.2-2005", "O114197"),
    VAM_O120564=VAM("Panton chair, 1960", "CIRC.74-1969", "O120564"), VAM_O165200=VAM("LEM bar stool, 1999",
    "W.37-2008", "O165200"), VAM_O115748=VAM("Knotted chair, 1996", "W.49-2005", "O115748"),
    VAM_O1299501=VAM("Materialized Sketch, 2005", "W.10:1 to 3-2014", "O1299501"), VAM_O113390=VAM("Settle, 1600-50",
    "W.60-1925", "O113390"), VAM_O60670=VAM("Settee, ca. 1740", "676:1 to 3-1890", "O60670"),
    VAM_O49426=VAM("Daybed, 1730-40", "W.64-1938", "O49426"), VAM_O129663=VAM("Chaise longue, 18th century", "W.9-1942",
    "O129663"), VAM_O451400=VAM("Charpai, mid-19th century", "01342(IS)", "O451400"),
    VAM_O129900=VAM("Charpai leg, ca. 1880", "IS.763C-1883", "O129900"), VAM_O373910=VAM("Bench, ca. 1870",
    "M.938-1983", "O373910"), VAM_O59296=VAM("Cast-iron armchair, ca. 1835 (recorded weight)", "W.10-1986", "O59296"),
    VAM_O371991=VAM("Pew, ca. 1877", "W.27-1983", "O371991"), MOMA110615=MOMA("Michael Thonet, Chair no. 14, 1881",
    "461.2008"), MOMA4369=MOMA("Ludwig Mies van der Rohe, Barcelona chair, designed 1929", "552.1953"),
    MOMA3325=MOMA("Charles and Ray Eames, Lounge chair and ottoman, 1956", "336.1960.a-b"),
    MOMA3333=MOMA("Verner Panton, Stacking side chair, 1959-60", "339.1969"),
    MOMA2796=MOMA("Le Corbusier, Pierre Jeanneret and Charlotte Perriand, Chaise longue (LC/4), 1928", "223.1950"),
    MOMA3521=MOMA("Ludwig Mies van der Rohe, Couch, designed 1930", "416.1976"),
    MOMA3261=MOMA("Hector Guimard, Desk, ca. 1899", "310.1949.a-c"), MOMA2520=MOMA("Arne Jacobsen, Table, ca. 1952",
    "139.1955"),
    CMA1964228="The Cleveland Museum of Art, Low table (kang zhuo) with dragons in clouds, 1600s-1700s, 1964.228",
    LIANGYI037="Liang Yi Museum, Luohan bed, LYMF-037",
    CHRISTIES6451848="Christie's, An unusually large huanghuali bed (luohanchuang), 17th century, lot 6451848",
    THONET214="Gebrüder Thonet, Bentwood chair 214, product specification",
    KNOLLWASSILY="Knoll, Wassily chair, product specification",
    KNOLLBARCELONA="Knoll, Barcelona chair, product specification",
    DWRCOUCH="Design Within Reach, Barcelona couch (Knoll), product specification",
    HMLOUNGE="Herman Miller, Eames lounge chair and ottoman, product specification",
    HMTASK="Herman Miller, New Aeron chairs, technical specifications",
    SELENCYZAISU="Selency, dealer listing: zaisu chair by Kenji Fujimori for Tendo Mokko, 1963",
    HABITATCHESTERFIELD="Habitat, Chesterfield leather 3 seater sofa, product specification",
    DWRTOGO="Design Within Reach, Togo sofa, product specification",
    OPEN_FRAME_BULK="Estimate from the weight per bounding box of recorded open-frame chairs: Thonet 214; The Metropolitan Museum of Art, 2001.207 and 1986.164; Victoria and Albert Museum, W.4-1991",
    UPHOLSTERED_BULK="Estimate from the weight per bounding box of upholstered pieces with published masses: Barcelona couch, Chesterfield and Togo sofas",
    LIGNEROSETTOGO="Ligne Roset, Togo medium sofa, product specification"))
