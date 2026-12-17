// Narrated films shown in the docs, each with its captions served from this site
export const films = {
  wait: {
    src: "https://res.cloudinary.com/drwbqceye/video/upload/vc_h264,q_auto/v1797455158/wait-film_dptqxl.mp4",
    poster:
      "https://res.cloudinary.com/drwbqceye/video/upload/so_2,w_1280,f_auto,q_auto/v1797455158/wait-film_dptqxl.jpg",
    title: "P.E.R.K.S. Training Film No. 3: Waiting",
    description:
      "An operator waits decades at his post for a bell, until an automaton is set down to watch the drum for him, the way activity wait watches for matching activity while you get on with other work.",
    captions: { src: "/captions/wait-film.vtt" },
  },
};

export type FilmName = keyof typeof films;
