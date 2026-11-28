UPDATE collector_chain_channels
  SET following = 1
  WHERE gyblos = 1 AND status = 'closed' AND following = 0 AND follow_until IS NOT NULL;
