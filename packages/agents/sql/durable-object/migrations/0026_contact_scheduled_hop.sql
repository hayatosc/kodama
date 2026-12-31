ALTER TABLE kodama_contact_requests ADD COLUMN scheduled_hop INTEGER;

-- Legacy contacts lack scheduling provenance. Do not grant a fresh follow-up budget.
UPDATE kodama_contact_requests
SET scheduled_hop = 5
WHERE state IN ('dispatching', 'submitted');
