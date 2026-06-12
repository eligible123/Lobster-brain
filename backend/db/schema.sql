CREATE TABLE task(
  id BIGINT PRIMARY KEY AUTO_INCREMENT,
  task_no VARCHAR(64) NOT NULL UNIQUE,
  user_id BIGINT NULL,
  org_id BIGINT NULL,
  content VARCHAR(500) NOT NULL,
  task_type VARCHAR(50) NOT NULL,
  status VARCHAR(50) NOT NULL,
  current_step VARCHAR(200) NULL,
  params JSON NULL,
  result TEXT NULL,
  error_code VARCHAR(100) NULL,
  agent_id VARCHAR(100) NULL,
  machine_name VARCHAR(200) NULL,
  create_time DATETIME NOT NULL,
  queued_time DATETIME NULL,
  start_time DATETIME NULL,
  finish_time DATETIME NULL,
  update_time DATETIME NOT NULL,
  INDEX idx_task_status(status),
  INDEX idx_task_type(task_type),
  INDEX idx_task_create_time(create_time),
  INDEX idx_task_agent(agent_id)
);

CREATE TABLE task_log(
  id BIGINT PRIMARY KEY AUTO_INCREMENT,
  task_id BIGINT NOT NULL,
  event VARCHAR(100) NOT NULL,
  detail TEXT NULL,
  status VARCHAR(50) NULL,
  error_code VARCHAR(100) NULL,
  agent_id VARCHAR(100) NULL,
  machine_name VARCHAR(200) NULL,
  create_time DATETIME NOT NULL,
  INDEX idx_task_log_task_id(task_id),
  INDEX idx_task_log_event(event),
  INDEX idx_task_log_create_time(create_time),
  CONSTRAINT fk_task_log_task FOREIGN KEY(task_id) REFERENCES task(id)
);

CREATE TABLE agent_node(
  id BIGINT PRIMARY KEY AUTO_INCREMENT,
  agent_id VARCHAR(100) NOT NULL UNIQUE,
  machine_name VARCHAR(200) NOT NULL,
  status VARCHAR(50) NOT NULL,
  capabilities JSON NULL,
  first_seen DATETIME NOT NULL,
  last_heartbeat DATETIME NOT NULL,
  offline_time DATETIME NULL,
  INDEX idx_agent_status(status),
  INDEX idx_agent_heartbeat(last_heartbeat)
);

CREATE TABLE task_status_flow(
  id BIGINT PRIMARY KEY AUTO_INCREMENT,
  task_id BIGINT NOT NULL,
  from_status VARCHAR(50) NULL,
  to_status VARCHAR(50) NOT NULL,
  reason VARCHAR(200) NULL,
  create_time DATETIME NOT NULL,
  INDEX idx_status_flow_task(task_id),
  CONSTRAINT fk_status_flow_task FOREIGN KEY(task_id) REFERENCES task(id)
);
