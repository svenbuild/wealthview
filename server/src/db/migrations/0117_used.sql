-- What is taken out of a goal for its purpose counts as reached. Not for one that has to be filled up again (the
-- emergency fund). A choice 'other' in plan_answer: taken out of goal_id for something else, so it is missing there.
ALTER TABLE plan_goal ADD COLUMN refill INTEGER NOT NULL DEFAULT 0;
