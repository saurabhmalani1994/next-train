/** Notices that the agencies' licences ask for. The app must show those of each system it uses. */
export const BAY_AREA_ATTRIBUTION = {
  bart: { text: "BART data provided by Bay Area Rapid Transit. This app is not made or endorsed by BART.", url: "https://www.bart.gov/dla" },
  caltrain: { text: "Caltrain data provided by the Peninsula Corridor Joint Powers Board. This app is not made or endorsed by Caltrain.", url: "https://www.caltrain.com/developer-resources" },
  muni: {
    text: "Muni schedules: Reproduced with permission granted by the City and County of San Francisco. The information has been provided by means of a "
      + "nonexclusive, limited, and revocable license granted by the City and County of San Francisco. The City and County of San Francisco does not guarantee "
      + "the accuracy, adequacy, completeness or usefulness of any information. The City and County of San Francisco provides this information \"as is,\" "
      + "without warranty of any kind, express or implied, including but not limited to warranties of merchantability or fitness for a particular purpose, "
      + "and assumes no responsibility for anyone's use of the information.",
    url: "https://www.sfmta.com/reports/gtfs-transit-data",
  },
  /** Only when live Muni or Caltrain data is used. The licence wants it close to the times. */
  live511: { text: "Data provided by 511.org", url: "https://www.511.org" },
} as const;
