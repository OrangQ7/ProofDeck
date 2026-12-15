-- Default amount the fund invests per deal; pre-fills each new deal's requested check size, which the user can still change.
ALTER TABLE `funds` ADD `default_check_size` real;
