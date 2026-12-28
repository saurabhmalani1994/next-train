/** Where the pretend phone is. */
export interface Place {
  latitude: number;
  longitude: number;
  accuracy?: number;
}

export const PLACES = {
  timesSq: { latitude: 40.7553, longitude: -73.9873 },
  /** PATH and NJ Transit in one building. */
  newarkPenn: { latitude: 40.7347, longitude: -74.1644 },
  /** PATH at 33rd Street, next to 34 St-Herald Sq. */
  path33: { latitude: 40.7491, longitude: -73.9882 },
  /** PATH with no other system near. */
  groveStreet: { latitude: 40.7196, longitude: -74.0431 },
  nyPenn: { latitude: 40.7506, longitude: -73.9935 },
  /** Only the J, M and Z stop here, and the M runs the other way round. */
  marcyAv: { latitude: 40.7084, longitude: -73.9577 },
  unionSq: { latitude: 40.734789, longitude: -73.99073 },
  trenton: { latitude: 40.2185, longitude: -74.7539 },
  /** Bus stop 83139, "Aft Joo Chiat Pl". */
  jooChiatBusStop: { latitude: 1.31451, longitude: 103.90998 },
  /** An MRT interchange of three lines. */
  dhobyGhaut: { latitude: 1.29941, longitude: 103.8455 },
  cityHallSingapore: { latitude: 1.2931, longitude: 103.852 },
  /** BART and Caltrain in one station. */
  millbrae: { latitude: 37.6, longitude: -122.3867 },
  sanJose: { latitude: 37.3297, longitude: -121.9022 },
  /** Only Muni stops here. */
  churchAndDuboce: { latitude: 37.7694, longitude: -122.4292 },
  /** Far from every region, planned ones included. */
  denver: { latitude: 39.7392, longitude: -104.9903 },
} satisfies Record<string, Place>;
