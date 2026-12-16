-- The function delete-vehicle deletes a vehicle of the user, once its files are gone. It filters on the
-- owner and the status itself: clients keep no delete grant. Its tasks go by cascade; its credit entries
-- stay, without the link to the vehicle.
grant delete on public.vehicles to service_role;
