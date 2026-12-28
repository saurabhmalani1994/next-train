/**
 * Two-character codes the live feed uses, by timetable stop_id.
 * Source: the `dvStations` list embedded in NJ Transit's own DepartureVision page,
 * https://www.njtransit.com/dv-to, read 2026-12-27 and matched to our stations by name (see README).
 * To be replaced by the developer API's own station list once there is a login: `npm run check-live` prints the new lines.
 */
export const STATION_CODES: Readonly<Record<string, string>> = {
  "1": "PH", // 30th St. Phl.
  "2": "AB", // Absecon
  "3": "AZ", // Allendale
  "4": "AH", // Allenhurst
  "5": "AS", // Anderson Street
  "6": "AN", // Annandale
  "8": "AP", // Asbury Park
  "9": "AO", // Atco
  "10": "AC", // Atlantic City
  "11": "AV", // Avenel
  "12": "BI", // Basking Ridge
  "13": "BH", // Bay Head
  "14": "MC", // Bay Street
  "15": "BS", // Belmar
  "17": "BY", // Berkeley Heights
  "18": "BV", // Bernardsville
  "19": "BM", // Bloomfield
  "20": "BN", // Boonton
  "21": "BK", // Bound Brook
  "22": "BB", // Bradley Beach
  "23": "BU", // Brick Church
  "24": "BW", // Bridgewater
  "25": "BF", // Broadway
  "26": "CB", // Campbell Hall
  "27": "CM", // Chatham
  "28": "CY", // Cherry Hill
  "29": "IF", // Clifton
  "30": "CN", // Convent
  "31": "RL", // Roselle Park
  "32": "XC", // Cranford
  "33": "DL", // Delawanna
  "34": "DV", // Denville
  "35": "DO", // Dover
  "36": "DN", // Dunellen
  "37": "EO", // East Orange
  "38": "ED", // Edison Station
  "39": "EH", // Egg Harbor
  "40": "EL", // Elberon
  "41": "EZ", // Elizabeth
  "42": "EN", // Emerson
  "43": "EX", // Essex Street
  "44": "FW", // Fanwood
  "45": "FH", // Far Hills
  "46": "GD", // Garfield
  "47": "GW", // Garwood
  "48": "GI", // Gillette
  "49": "GL", // Gladstone
  "50": "GG", // Glen Ridge
  "51": "GK", // Glen Rock Boro Hall
  "52": "RS", // Glen Rock Main Line
  "54": "HQ", // Hackettstown
  "55": "HN", // Hammonton
  "57": "RM", // Harriman
  "58": "HW", // Hawthorne
  "59": "HZ", // Hazlet
  "60": "HG", // High Bridge
  "61": "HI", // Highland Avenue
  "62": "HD", // Hillsdale
  "63": "HB", // Hoboken
  "64": "UF", // Hohokus
  "67": "HP", // Lake Hopatcong
  "68": "ON", // Lebanon
  "69": "LP", // Lincoln Park
  "70": "LI", // Linden
  "71": "LW", // Lindenwold
  "72": "FA", // Little Falls
  "73": "LS", // Little Silver
  "74": "LB", // Long Branch
  "75": "LN", // Lyndhurst
  "76": "LY", // Lyons
  "77": "MA", // Madison
  "78": "MZ", // Mahwah
  "79": "SQ", // Manasquan
  "81": "MW", // Maplewood
  "83": "MP", // Metropark
  "84": "MU", // Metuchen
  "85": "MI", // Middletown NJ
  "86": "MD", // Middletown NY
  "87": "MB", // Millburn
  "88": "GO", // Millington
  "89": "HS", // Montclair Heights
  "90": "ZM", // Montvale
  "91": "MX", // Morris Plains
  "92": "MR", // Morristown
  "93": "OL", // Mount Olive
  "94": "TB", // Mount Tabor
  "95": "MS", // Mountain Avenue
  "96": "ML", // Mountain Lakes
  "97": "MT", // Mountain Station
  "98": "MV", // Mountain View
  "99": "MH", // Murray Hill
  "100": "NN", // Nanuet
  "101": "NT", // Netcong
  "102": "NE", // Netherwood
  "103": "NB", // New Brunswick
  "104": "NV", // New Providence
  "105": "NY", // New York Penn Station
  "106": "ND", // Newark Broad St
  "107": "NP", // Newark Penn Station
  "108": "OR", // North Branch
  "109": "NZ", // North Elizabeth
  "110": "NH", // New Bridge Landing
  "111": "OD", // Oradell
  "112": "OG", // Orange
  "113": "OS", // Otisville
  "114": "PV", // Park Ridge
  "115": "PS", // Passaic
  "116": "RN", // Paterson
  "117": "PC", // Peapack
  "118": "PQ", // Pearl River
  "119": "PE", // Perth Amboy
  "120": "PF", // Plainfield
  "121": "PL", // Plauderville
  "122": "PP", // Point Pleasant
  "123": "PO", // Port Jervis
  "124": "PR", // Princeton
  "125": "PJ", // Princeton Jct.
  "126": "FZ", // Radburn
  "127": "RH", // Rahway
  "128": "RY", // Ramsey
  "129": "RA", // Raritan
  "130": "RB", // Red Bank
  "131": "RW", // Ridgewood
  "132": "RG", // River Edge
  "134": "RF", // Rutherford
  "135": "CW", // Salisbury Mills-Cornwall
  "136": "RT", // Short Hills
  "137": "XG", // Sloatsburg
  "138": "SM", // Somerville
  "139": "CH", // South Amboy
  "140": "SO", // South Orange
  "141": "LA", // Spring Lake
  "142": "SV", // Spring Valley
  "143": "SG", // Stirling
  "144": "SF", // Suffern
  "145": "ST", // Summit
  "146": "TE", // Teterboro
  "147": "TO", // Towaco
  "148": "TR", // Trenton Transit Center
  "149": "TC", // Tuxedo
  "150": "UM", // Upper Montclair
  "151": "WK", // Waldwick
  "152": "WA", // Walnut Street
  "153": "WG", // Watchung Avenue
  "154": "WT", // Watsessing Avenue
  "155": "WF", // Westfield
  "156": "WW", // Westwood
  "157": "WH", // White House
  "158": "WB", // Woodbridge
  "159": "WL", // Woodcliff Lake
  "160": "WR", // Wood-Ridge
  "32905": "HL", // Hamilton
  "32906": "JA", // Jersey Ave.
  "37169": "AM", // Aberdeen-Matawan
  "37953": "NA", // Newark Airport Railroad Station
  "38081": "UV", // MSU
  "38105": "US", // Union
  "38174": "TS", // Secaucus Lower Level
  "38187": "SE", // Secaucus Upper Level
  "38417": "17", // Ramsey Route 17 Station
  "39472": "HV", // Mount Arlington
  "39635": "23", // Wayne/Route 23 Transit Center
  "40570": "XU", // Meadowlands Rail Station
  "43298": "PN", // Pennsauken Transit Center
  "43599": "WM", // Wesmont
};
