export const LICENCE_URL = "https://datamall.lta.gov.sg/content/datamall/en/SingaporeOpenDataLicence.html";

/** The licence requires this notice, with a link to LICENCE_URL, wherever the app shows the data. */
export const attribution = (accessedOn: string): string =>
  `Contains information from LTA bus and train datasets accessed on ${accessedOn} from LTA DataMall and ` +
  `data.gov.sg which is made available under the terms of the Singapore Open Data Licence version 1.0.`;
