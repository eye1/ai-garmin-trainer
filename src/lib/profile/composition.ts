import {
  getTrainerProfile,
  saveTrainerProfile,
} from "../db/profile-repository";
import { createProfile } from "./application";

export const trainerProfile = createProfile({
  read: () => getTrainerProfile(),
  save: (profile) => saveTrainerProfile(profile),
});
