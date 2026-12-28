/** "Local Weekday" and "Local Weekend" are both Local to riders. The live feed uses the same names as the timetable. */
export const caltrainRoute = (name: string) => name.replace(/ (Weekday|Weekend)$/, "");

/** Trips are named after the train number, with a letter in front on days with a modified schedule: "M101" is train 101. */
export const caltrainNumber = (trip: string) => trip.replace(/^[A-Z]+(?=\d)/, "");
