import type { Recap } from "../src/index";

export const point = {
  time: "00:00:01",
  seconds: 1,
  title: "Example point",
  description: "Example description",
};

export const recap: Recap = {
  schemaVersion: "1.0",
  video: {
    id: "abcdefghijk",
    url: "https://www.youtube.com/watch?v=abcdefghijk",
    title: "Example – “quoted”",
  },
  abstract: "Short summary",
  mainTakeaway: "Main point",
  highlights: [point],
  sections: [{ title: "Example section", points: [point] }],
  conclusion: "Done",
  generation: { createdAt: "2026-11-10T10:00:00Z" },
};

export const testVectorRecap = {
  schemaVersion: "1.0",
  video: {
    id: "UF8uR6Z6KLc",
    url: "https://www.youtube.com/watch?v=UF8uR6Z6KLc",
    title: "Steve Jobs' 2005 Stanford Commencement Address",
  },
  abstract:
    "Three stories from Jobs' life about connecting the dots, love and loss, and death.",
  mainTakeaway:
    "Your time is limited, so don't waste it living someone else's life.",
  highlights: [
    {
      time: "00:05:07",
      seconds: 307,
      title: "Connecting the dots",
      description: "You can only connect the dots looking backwards.",
    },
  ],
  sections: [
    {
      title: "Death",
      points: [
        {
          time: "00:12:32",
          seconds: 752,
          title: "Your time is limited",
          description: "Don't live someone else's life.",
        },
      ],
    },
  ],
  conclusion: "Stay hungry. Stay foolish.",
};
