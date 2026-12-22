import { cloudinaryVideo } from "../images/cloudinary";

// Narrated films shown in the docs, each with its captions served from this site
export const films = {
  wait: {
    ...cloudinaryVideo("v1797455158/wait-film_dptqxl", 2),
    title: "P.E.R.K.S. Training Film No. 3: Waiting",
    description:
      "An operator waits decades at his post for a bell, until an automaton is set down to watch the drum for him, the way activity wait watches for matching activity while you get on with other work.",
    captions: { src: "/captions/wait-film.vtt" },
  },
};

export type FilmName = keyof typeof films;
