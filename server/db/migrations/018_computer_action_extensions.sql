ALTER TABLE computer_agent_commands
  DROP CONSTRAINT IF EXISTS computer_agent_commands_tool_id_check;

ALTER TABLE computer_agent_commands
  ADD CONSTRAINT computer_agent_commands_tool_id_check
  CHECK (tool_id IN (
    'computer_screenshot', 'computer_click', 'computer_type',
    'computer_scroll', 'computer_open_app', 'computer_key',
    'computer_open_file', 'computer_open_url', 'computer_list_windows'
  ));
