-- WO-966: choosing a variant takes the other designs off the board of their conversation; nothing is deleted.
GRANT UPDATE ("conversation_id") ON TABLE "design_projects" TO prdm_app;
