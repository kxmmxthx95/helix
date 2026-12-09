/** The teaching-doc header names only the last part of "subject › lesson › topic": the topic, or the lesson when there is none. */
export const docHeading = (title: string) => title.split(" › ").pop() ?? "";
