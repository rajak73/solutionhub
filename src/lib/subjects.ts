// What the site covers. Edit this list to add, remove or launch subjects/projects.
export type Track = {
  slug: string;
  name: string;
  emoji: string;
  blurb: string;
  topics: string[];
  tone: string; // card background
  accent: string; // text accent
};

export const SUBJECTS: Track[] = [
  {
    slug: "maths",
    name: "Maths",
    emoji: "➗",
    blurb: "From algebra to calculus, every step worked out.",
    topics: ["Algebra", "Calculus", "Probability"],
    tone: "bg-violet-soft",
    accent: "text-violet",
  },
  {
    slug: "physics",
    name: "Physics",
    emoji: "⚛️",
    blurb: "Concepts, formulas and numericals made simple.",
    topics: ["Mechanics", "Electricity", "Optics"],
    tone: "bg-sky-soft",
    accent: "text-sky",
  },
  {
    slug: "chemistry",
    name: "Chemistry",
    emoji: "🧪",
    blurb: "Reactions, equations and mechanisms explained.",
    topics: ["Physical", "Organic", "Inorganic"],
    tone: "bg-mint-soft",
    accent: "text-mint",
  },
  {
    slug: "biology",
    name: "Biology",
    emoji: "🧬",
    blurb: "Diagrams, processes and the why behind life.",
    topics: ["Cell biology", "Genetics", "Human body"],
    tone: "bg-pink-soft",
    accent: "text-pink",
  },
];

export const UPCOMING: Track[] = [
  {
    slug: "turing-2",
    name: "Turing 2",
    emoji: "🤖",
    blurb: "A full project of problems with explanations and golden solutions.",
    topics: [],
    tone: "bg-subtle",
    accent: "text-foreground",
  },
  {
    slug: "insight",
    name: "Insight",
    emoji: "🔍",
    blurb: "A full project of problems with explanations and golden solutions.",
    topics: [],
    tone: "bg-subtle",
    accent: "text-foreground",
  },
];
